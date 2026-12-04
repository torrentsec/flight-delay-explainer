import type { AirportInfo } from '../core/geo';
import type { FlightLeg } from '../core/types';
import { localDate } from '../core/time';
import type { FlightDataProvider, FlightRangeSource, Fetcher } from './interfaces';
import { ttlForInstant } from './ttl';

// AeroAPI v4. Base URL and the x-apikey header are confirmed from FlightAware's own sample apps.
// Field names follow the v4 flight object. Everything is read defensively, so a missing
// field degrades the answer rather than breaking it.
const BASE = 'https://aeroapi.flightaware.com/aeroapi';
const SOURCE = 'FlightAware AeroAPI';
/**
 * /flights/{ident} only reaches back about 10 days. Older data would need /history, which costs
 * more and may not be on the plan, so it isn't used: the flight store keeps older legs instead.
 */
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

export interface AeroApiOptions {
  now?: () => number;
  /**
   * Cache raw responses in KV. Turn this off when a `StoredFlightData` sits in front,
   * which stores legs itself.
   */
  kvCache?: boolean;
}

export class AeroApiProvider implements FlightDataProvider, FlightRangeSource {
  readonly name = SOURCE;
  private now: () => number;
  private kvCache: boolean;
  constructor(
    private apiKey: string,
    private fetcher: Fetcher,
    opts: AeroApiOptions = {},
  ) {
    this.now = opts.now ?? Date.now;
    this.kvCache = opts.kvCache ?? true;
  }

  private get<T>(path: string, params: Record<string, string>, what: string, ttlSeconds: number, emptyOn?: number[], empty?: T) {
    const qs = new URLSearchParams(params).toString();
    const url = `${BASE}${path}${qs ? `?${qs}` : ''}`;
    return this.fetcher.json<T>({
      source: SOURCE,
      what,
      key: `aeroapi:${path}?${qs}`,
      ttlSeconds,
      cache: this.kvCache,
      emptyOn,
      empty,
      request: () => fetch(url, { headers: { 'x-apikey': this.apiKey, accept: 'application/json' } }),
    });
  }

  /** `/flights/{ident}` only reaches back about 10 days. Older days come from the store or not at all. */
  earliest(now: number): number {
    return now - FLIGHTS_LOOKBACK_DAYS * dayMs + 3600_000;
  }

  private async flights(ident: string, identType: string, start: number, end: number, what: string, maxPages: number, ttl?: number) {
    const res = await this.get<{ flights?: RawFlight[] }>(
      `/flights/${encodeURIComponent(ident)}`,
      { start: iso(start), end: iso(end), ident_type: identType, max_pages: String(maxPages) },
      what,
      ttl ?? ttlForInstant(iso(end), this.now()),
      [404],
      { flights: [] },
    );
    return (res.flights ?? []).map(mapAeroFlight);
  }

  identRange(ident: string, start: number, end: number): Promise<FlightLeg[]> {
    return this.flights(ident, 'designator', start, end, `flights for ${ident}`, 2);
  }

  registrationRange(registration: string, start: number, end: number): Promise<FlightLeg[]> {
    return this.flights(registration, 'registration', start, end, `flights by ${registration}`, 2);
  }

  async departuresRange(airport: string, start: number, end: number): Promise<FlightLeg[]> {
    const res = await this.get<{ departures?: RawFlight[] }>(
      `/airports/${encodeURIComponent(airport)}/flights/departures`,
      { start: iso(start), end: iso(end), type: 'Airline', max_pages: '2' },
      `departures from ${airport}`,
      ttlForInstant(iso(end), this.now()),
      [404],
      { departures: [] },
    );
    return (res.departures ?? []).map(mapAeroFlight);
  }

  async flightsByIdent(ident: string, date: string): Promise<FlightLeg[]> {
    // Search a window wide enough to cover any time zone, then keep the local date.
    const day = Date.parse(`${date}T00:00:00Z`);
    const legs = await this.flights(ident, 'designator', day - dayMs, day + 2 * dayMs, `flights for ${ident}`, 1);
    return legs.filter((f) => f.scheduledOut && localDate(f.scheduledOut, f.origin.timezone ?? 'UTC') === date);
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
    // Round to the hour so repeated requests share a cache entry.
    const hour = 3_600_000;
    const end = Math.floor(Date.parse(before) / hour) * hour;
    const start = Math.max(end - days * dayMs, Math.ceil(this.earliest(this.now()) / hour) * hour);
    if (start >= end) return [];
    const legs = await this.flights(ident, 'designator', start, end, `recent ${ident}`, 2, 6 * 3600);
    return legs.sort((a, b) => (b.scheduledOut ?? '').localeCompare(a.scheduledOut ?? ''));
  }

  flightsByRegistration(registration: string, start: string, end: string): Promise<FlightLeg[]> {
    return this.registrationRange(registration, Date.parse(start), Date.parse(end));
  }

  airportDepartures(airport: string, start: string, end: string): Promise<FlightLeg[]> {
    return this.departuresRange(airport, Date.parse(start), Date.parse(end));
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
