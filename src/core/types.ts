/** An airport as the providers describe it. Times elsewhere are always UTC ISO strings. */
export interface AirportRef {
  iata?: string;
  icao?: string;
  /** IANA zone, e.g. "Asia/Seoul". */
  timezone?: string;
}

/**
 * One flight leg. Gate times are "out" (pushback) and "in" (on blocks);
 * runway times are "off" and "on". All values are UTC ISO-8601 strings.
 */
export interface FlightLeg {
  id: string;
  ident: string;
  identIata?: string;
  operatorIcao?: string;
  operatorIata?: string;
  origin: AirportRef;
  destination: AirportRef;
  registration?: string;
  aircraftType?: string;
  icao24?: string;
  inboundId?: string;
  status?: string;
  cancelled?: boolean;
  diverted?: boolean;
  scheduledOut?: string;
  estimatedOut?: string;
  actualOut?: string;
  scheduledOff?: string;
  actualOff?: string;
  scheduledOn?: string;
  estimatedOn?: string;
  actualOn?: string;
  scheduledIn?: string;
  estimatedIn?: string;
  actualIn?: string;
}

export interface Metar {
  station: string;
  time: string;
  raw: string;
  visibilityM?: number;
  windKt?: number;
  gustKt?: number;
  weather?: string;
  ceilingFt?: number;
}

export interface TrackFlight {
  icao24: string;
  callsign?: string;
  departureIcao?: string;
  arrivalIcao?: string;
  firstSeen: string;
  lastSeen: string;
}

export interface LivePosition {
  hex: string;
  callsign?: string;
  registration?: string;
  lat?: number;
  lon?: number;
  altitudeFt?: number;
  groundSpeedKt?: number;
  seenSecondsAgo?: number;
}

export type Confidence = 'high' | 'medium' | 'low';
