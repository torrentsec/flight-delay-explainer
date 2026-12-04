import type { AirportInfo } from '../core/geo';
import type { FlightLeg, LivePosition, Metar, TrackFlight } from '../core/types';

/** One upstream call, recorded so the UI can show where the data came from and how fresh it is. */
export interface SourceCall {
  source: string;
  what: string;
  fetchedAt: string;
  fromCache: boolean;
  /** Served from an expired cache entry because the upstream failed. */
  stale?: boolean;
  error?: string;
}

/** Thrown when an upstream says we've used up our quota or are calling too fast. */
export class QuotaError extends Error {
  constructor(
    public source: string,
    message: string,
    public retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = 'QuotaError';
  }
}

export interface FlightDataProvider {
  readonly name: string;
  /** Flights with this ident (e.g. "BA117") whose scheduled departure falls on the given local date. */
  flightsByIdent(ident: string, date: string): Promise<FlightLeg[]>;
  /** A specific flight instance by the provider's id. */
  flightById(id: string): Promise<FlightLeg | undefined>;
  /** Completed instances of this ident over the last `days` days, newest first. */
  recentFlights(ident: string, days: number, before: string): Promise<FlightLeg[]>;
  /** Flights an aircraft operated between two instants. */
  flightsByRegistration?(registration: string, start: string, end: string): Promise<FlightLeg[]>;
  /** Departures from an airport between two instants, with scheduled and actual times. */
  airportDepartures(airport: string, start: string, end: string): Promise<FlightLeg[]>;
  airport?(code: string): Promise<AirportInfo | undefined>;
}

/**
 * Raw time-range queries, so a store can ask for just the part of a window it hasn't got.
 * Instants are epoch milliseconds and windows are [start, end) on scheduled departure.
 */
export interface FlightRangeSource {
  readonly name: string;
  identRange(ident: string, start: number, end: number): Promise<FlightLeg[]>;
  registrationRange(registration: string, start: number, end: number): Promise<FlightLeg[]>;
  departuresRange(airport: string, start: number, end: number): Promise<FlightLeg[]>;
  flightById(id: string): Promise<FlightLeg | undefined>;
  airport?(code: string): Promise<AirportInfo | undefined>;
  /** The earliest instant the range queries can reach. */
  earliest(now: number): number;
}

export interface TrackProvider {
  readonly name: string;
  /** Flights seen for an aircraft between two instants. Usually only available for past days. */
  flightsByAircraft?(icao24: string, start: string, end: string): Promise<TrackFlight[]>;
  /** The aircraft's current position, if it's being tracked. */
  livePosition?(query: { registration?: string; icao24?: string; callsign?: string }): Promise<LivePosition | undefined>;
}

export interface WeatherProvider {
  readonly name: string;
  /** METARs for an ICAO station between two instants. */
  metars(icao: string, start: string, end: string): Promise<Metar[]>;
}

export interface Providers {
  flights: FlightDataProvider;
  tracks: TrackProvider[];
  weather?: WeatherProvider;
}

/** Shared by the real providers: a fetch that goes through the cache and records the call. */
export interface Fetcher {
  json<T>(opts: {
    source: string;
    what: string;
    key: string;
    ttlSeconds: number;
    request: () => Promise<Response>;
    /** Read and write the KV cache. Default true; turn off when the caller stores the data itself. */
    cache?: boolean;
    /** HTTP statuses that mean "no data" rather than failure. */
    emptyOn?: number[];
    empty?: T;
  }): Promise<T>;
}
