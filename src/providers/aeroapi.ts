import type { AirportInfo } from '../core/geo';
import type { FlightLeg } from '../core/types';
import { localDate } from '../core/time';
import type { FlightDataProvider, Fetcher } from './interfaces';
import { ttlForInstant } from './ttl';

// AeroAPI v4. Base URL and the x-apikey header are confirmed from FlightAware's own sample apps.
// Field names follow the v4 flight object. Everything is read defensively, so a missing
// field degrades the answer rather than breaking it.
const BASE = 'https://aeroapi.flightaware.com/aeroapi';
const SOURCE = 'FlightAware AeroAPI';
/** /flights/{ident} only reaches back about 10 days; older data needs /history (a costlier call). */
const FLIGHTS_LOOKBACK_DAYS = 10;

interface RawAirport {
  code?: string;
  code_iata?: string | null;
  code_icao?: string | null;
  timezone?: string | null;
}

interface RawFlight {
  ident?: string;
  ident_iata?: string | null;
  fa_flight_id?: string;
  operator_icao?: string | null;
  operator_iata?: string | null;
  registration?: string | null;
  aircraft_type?: string | null;
  inbound_fa_flight_id?: string | null;
  status?: string | null;
  cancelled?: boolean;
  diverted?: boolean;
  origin?: RawAirport | null;
  destination?: RawAirport | null;
  scheduled_out?: string | null;
  estimated_out?: string | null;
  actual_out?: string | null;
  scheduled_off?: string | null;
  actual_off?: string | null;
  scheduled_on?: string | null;
  estimated_on?: string | null;
  actual_on?: string | null;
  scheduled_in?: string | null;
  estimated_in?: string | null;
  actual_in?: string | null;
}

const v = <T>(x: T | null | undefined): T | undefined => (x === null ? undefined : x);

function airportRef(a: RawAirport | null | undefined) {
  return { iata: v(a?.code_iata), icao: v(a?.code_icao) ?? v(a?.code), timezone: v(a?.timezone) };
}

export function mapAeroFlight(f: RawFlight): FlightLeg {
  return {
    id: f.fa_flight_id ?? `${f.ident}-${f.scheduled_out}`,
    ident: f.ident ?? '?',
    identIata: v(f.ident_iata),
    operatorIcao: v(f.operator_icao),
    operatorIata: v(f.operator_iata),
    origin: airportRef(f.origin),
    destination: airportRef(f.destination),
    registration: v(f.registration),
    aircraftType: v(f.aircraft_type),
    inboundId: v(f.inbound_fa_flight_id),
    status: v(f.status),
    cancelled: f.cancelled,
    diverted: f.diverted,
    scheduledOut: v(f.scheduled_out) ?? v(f.scheduled_off),
    estimatedOut: v(f.estimated_out),
    actualOut: v(f.actual_out),
    scheduledOff: v(f.scheduled_off),
    actualOff: v(f.actual_off),
    scheduledOn: v(f.scheduled_on),
    estimatedOn: v(f.estimated_on),
    actualOn: v(f.actual_on),
    scheduledIn: v(f.scheduled_in) ?? v(f.scheduled_on),
    estimatedIn: v(f.estimated_in),
    actualIn: v(f.actual_in),
  };
}

const dayMs = 86_400_000;
const iso = (t: number) => new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');

export class AeroApiProvider implements FlightDataProvider {
  readonly name = SOURCE;
  constructor(
    private apiKey: string,
    private fetcher: Fetcher,
    private now: () => number = Date.now,
  ) {}

  private get<T>(path: string, params: Record<string, string>, what: string, ttlSeconds: number, emptyOn?: number[], empty?: T) {
    const qs = new URLSearchParams(params).toString();
    const url = `${BASE}${path}${qs ? `?${qs}` : ''}`;
    return this.fetcher.json<T>({
      source: SOURCE,
      what,
      key: `aeroapi:${path}?${qs}`,
      ttlSeconds,
      emptyOn,
      empty,
      request: () => fetch(url, { headers: { 'x-apikey': this.apiKey, accept: 'application/json' } }),
    });
  }

  async flightsByIdent(ident: string, date: string): Promise<FlightLeg[]> {
    // Search a window wide enough to cover any time zone, then keep the local date.
    const day = Date.parse(`${date}T00:00:00Z`);
    const start = iso(day - dayMs);
    const end = iso(day + 2 * dayMs);
    const ttl = ttlForInstant(`${date}T12:00:00Z`, this.now());
    const res = await this.get<{ flights?: RawFlight[] }>(
      `/flights/${encodeURIComponent(ident)}`,
      { start, end, ident_type: 'designator', max_pages: '1' },
      `flights for ${ident}`,
      ttl,
      [404],
      { flights: [] },
    );
    return (res.flights ?? [])
      .map(mapAeroFlight)
      .filter((f) => f.scheduledOut && localDate(f.scheduledOut, f.origin.timezone ?? 'UTC') === date);
  }

  async flightById(id: string): Promise<FlightLeg | undefined> {
    const res = await this.get<{ flights?: RawFlight[] }>(
      `/flights/${encodeURIComponent(id)}`,
      {},
      `flight ${id}`,
      300,
      [404],
      { flights: [] },
    );
    const f = res.flights?.[0];
    if (!f) return undefined;
    return mapAeroFlight(f);
  }

  async recentFlights(ident: string, days: number, before: string): Promise<FlightLeg[]> {
    const end = Date.parse(before);
    const start = end - days * dayMs;
    const recentStart = Math.max(start, this.now() - FLIGHTS_LOOKBACK_DAYS * dayMs);
    // Round to the hour so repeated requests share a cache entry.
    const hour = 3_600_000;
    const params = (s: number, e: number) => ({
      start: iso(Math.floor(s / hour) * hour),
      end: iso(Math.floor(e / hour) * hour),
      ident_type: 'designator',
      max_pages: '2',
    });
    const out: RawFlight[] = [];
    if (recentStart < end) {
      const res = await this.get<{ flights?: RawFlight[] }>(
        `/flights/${encodeURIComponent(ident)}`,
        params(recentStart, end),
        `recent ${ident}`,
        6 * 3600,
        [404],
        { flights: [] },
      );
      out.push(...(res.flights ?? []));
    }
    if (start < recentStart) {
      // Older than the /flights window: try /history. Not every plan includes it, so failure is fine.
      try {
        const res = await this.get<{ flights?: RawFlight[] }>(
          `/history/flights/${encodeURIComponent(ident)}`,
          params(start, recentStart),
          `history ${ident}`,
          24 * 3600,
          [404],
          { flights: [] },
        );
        out.push(...(res.flights ?? []));
      } catch {
        // Recorded by the fetcher; the recent window is still usable.
      }
    }
    return out.map(mapAeroFlight).sort((a, b) => (b.scheduledOut ?? '').localeCompare(a.scheduledOut ?? ''));
  }

  async flightsByRegistration(registration: string, start: string, end: string): Promise<FlightLeg[]> {
    const res = await this.get<{ flights?: RawFlight[] }>(
      `/flights/${encodeURIComponent(registration)}`,
      { start, end, ident_type: 'registration', max_pages: '1' },
      `flights by ${registration}`,
      ttlForInstant(end, this.now()),
      [404],
      { flights: [] },
    );
    return (res.flights ?? []).map(mapAeroFlight);
  }

  async airportDepartures(airport: string, start: string, end: string): Promise<FlightLeg[]> {
    const res = await this.get<{ departures?: RawFlight[] }>(
      `/airports/${encodeURIComponent(airport)}/flights/departures`,
      { start, end, type: 'Airline', max_pages: '2' },
      `departures from ${airport}`,
      ttlForInstant(end, this.now()),
      [404],
      { departures: [] },
    );
    return (res.departures ?? []).map(mapAeroFlight);
  }

  async airport(code: string): Promise<AirportInfo | undefined> {
    const a = await this.get<{
      code_iata?: string;
      code_icao?: string;
      latitude?: number;
      longitude?: number;
      country_code?: string;
      timezone?: string;
      name?: string;
    }>(`/airports/${encodeURIComponent(code)}`, {}, `airport ${code}`, 30 * 86400, [404], {});
    if (a.latitude === undefined || a.longitude === undefined) return undefined;
    return {
      iata: a.code_iata ?? code,
      icao: a.code_icao ?? code,
      lat: a.latitude,
      lon: a.longitude,
      country: (a.country_code ?? '').toUpperCase(),
      timezone: a.timezone ?? 'UTC',
      name: a.name ?? code,
    };
  }
}
