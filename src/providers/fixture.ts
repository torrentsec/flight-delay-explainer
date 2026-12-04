import type { FlightLeg, LivePosition, Metar } from '../core/types';
import { localDate } from '../core/time';
import type { FlightDataProvider, Providers, TrackProvider, WeatherProvider } from './interfaces';

export interface FixtureData {
  /** Flight instances the "live" lookups can return. */
  flights: FlightLeg[];
  /** Past instances, used for history. */
  history: FlightLeg[];
  /** Departures by airport code (ICAO or IATA). */
  departures: Record<string, FlightLeg[]>;
  metars: Record<string, Metar[]>;
  positions?: Record<string, LivePosition>;
}

const inRange = (iso: string | undefined, start: string, end: string) => !!iso && iso >= start && iso < end;

/** Serves recorded data through the same interfaces as the real providers, so tests run offline. */
export class FixtureFlightProvider implements FlightDataProvider {
  readonly name = 'Fixture flight data';
  constructor(private data: FixtureData) {}

  async flightsByIdent(ident: string, date: string) {
    return this.data.flights.filter(
      (f) =>
        (f.ident === ident || f.identIata === ident) &&
        f.scheduledOut &&
        localDate(f.scheduledOut, f.origin.timezone ?? 'UTC') === date,
    );
  }
  async flightById(id: string) {
    return this.data.flights.find((f) => f.id === id) ?? this.data.history.find((f) => f.id === id);
  }
  async recentFlights(ident: string, days: number, before: string) {
    const start = new Date(Date.parse(before) - days * 86400_000).toISOString();
    return this.data.history
      .filter((f) => (f.ident === ident || f.identIata === ident) && inRange(f.scheduledOut, start, before))
      .sort((a, b) => (b.scheduledOut ?? '').localeCompare(a.scheduledOut ?? ''));
  }
  async airportDepartures(airport: string, start: string, end: string) {
    return (this.data.departures[airport] ?? []).filter((f) => inRange(f.scheduledOut, start, end));
  }
}

export class FixtureTrackProvider implements TrackProvider {
  readonly name = 'Fixture ADS-B';
  constructor(private data: FixtureData) {}
  async livePosition(q: { registration?: string }) {
    return q.registration ? this.data.positions?.[q.registration] : undefined;
  }
}

export class FixtureWeatherProvider implements WeatherProvider {
  readonly name = 'Fixture weather';
  constructor(private data: FixtureData) {}
  async metars(icao: string, start: string, end: string) {
    return (this.data.metars[icao] ?? []).filter((m) => m.time >= new Date(Date.parse(start) - 3600_000).toISOString() && m.time <= end);
  }
}

export function fixtureProviders(data: FixtureData): Providers {
  return {
    flights: new FixtureFlightProvider(data),
    tracks: [new FixtureTrackProvider(data)],
    weather: new FixtureWeatherProvider(data),
  };
}
