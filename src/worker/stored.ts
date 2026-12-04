import type { AirportInfo } from '../core/geo';
import type { FlightLeg } from '../core/types';
import { localDate } from '../core/time';
import type { FlightDataProvider, FlightRangeSource, SourceCall } from '../providers/interfaces';
import type { CoverageKind, FlightStore, Range } from './store';

const DAY = 86_400_000;
const HOUR = 3_600_000;
const MIN = 60_000;

/** How old stored data may be before it's fetched again. Ranges over 36 hours old never are. */
export const MAX_AGE = {
  /** Windows that reach into the last few hours or the future: things are still changing. */
  live: 3 * MIN,
  /** Windows that ended more than 6 hours ago: almost everything has landed. */
  recent: 6 * HOUR,
  /** History used for turnaround and block-time statistics: only completed legs matter. */
  history: 6 * HOUR,
} as const;

const maxAgeFor = (end: number, now: number) => (end < now - 6 * HOUR ? MAX_AGE.recent : MAX_AGE.live);

/**
 * Serves flight data from the D1 flight store and asks the upstream only for what's missing
 * or out of date. Every leg any query returns is kept, so later lookups (of this flight,
 * its inbound, or another flight from the same airport) can reuse it.
 */
export class StoredFlightData implements FlightDataProvider {
  readonly name: string;

  constructor(
    private upstream: FlightRangeSource,
    private store: FlightStore,
    private calls: SourceCall[],
    private now: () => number = Date.now,
  ) {
    this.name = upstream.name;
  }

  async flightsByIdent(ident: string, date: string): Promise<FlightLeg[]> {
    const day = Date.parse(`${date}T00:00:00Z`);
    const start = day - DAY;
    const end = day + 2 * DAY;
    const legs = await this.range({
      kind: 'ident',
      subject: ident,
      start,
      end,
      maxAge: maxAgeFor(end, this.now()),
      what: `flights for ${ident}`,
      fetch: (s, e) => this.upstream.identRange(ident, s, e),
      read: () => this.store.byIdent(ident, start, end),
    });
    return legs.filter((f) => f.scheduledOut && localDate(f.scheduledOut, f.origin.timezone ?? 'UTC') === date);
  }

  async recentFlights(ident: string, days: number, before: string): Promise<FlightLeg[]> {
    const end = Math.floor(Date.parse(before) / HOUR) * HOUR;
    const start = end - days * DAY;
    const legs = await this.range({
      kind: 'ident',
      subject: ident,
      start,
      end,
      maxAge: MAX_AGE.history,
      what: `recent ${ident}`,
      fetch: (s, e) => this.upstream.identRange(ident, s, e),
      read: () => this.store.byIdent(ident, start, end),
    });
    return legs.sort((a, b) => (b.scheduledOut ?? '').localeCompare(a.scheduledOut ?? ''));
  }

  flightsByRegistration(registration: string, startIso: string, endIso: string): Promise<FlightLeg[]> {
    const start = Date.parse(startIso);
    const end = Date.parse(endIso);
    return this.range({
      kind: 'registration',
      subject: registration,
      start,
      end,
      maxAge: maxAgeFor(end, this.now()),
      what: `flights by ${registration}`,
      fetch: (s, e) => this.upstream.registrationRange(registration, s, e),
      read: () => this.store.byRegistration(registration, start, end),
    });
  }

  airportDepartures(airport: string, startIso: string, endIso: string): Promise<FlightLeg[]> {
    const start = Date.parse(startIso);
    const end = Date.parse(endIso);
    return this.range({
      kind: 'departures',
      subject: airport,
      start,
      end,
      maxAge: maxAgeFor(end, this.now()),
      what: `departures from ${airport}`,
      fetch: (s, e) => this.upstream.departuresRange(airport, s, e),
      read: () => this.store.departures(airport, start, end),
    });
  }

  async flightById(id: string): Promise<FlightLeg | undefined> {
    const now = this.now();
    const stored = await this.store.get(id).catch(() => undefined);
    if (stored) {
      const t = Date.parse(stored.leg.scheduledIn ?? stored.leg.scheduledOut ?? '') || now;
      if (stored.final || now - stored.fetchedAt < maxAgeFor(t, now)) {
        this.log({ what: `flight ${id}`, fetchedAt: stored.fetchedAt, fromCache: true });
        return stored.leg;
      }
    }
    try {
      const leg = await this.upstream.flightById(id);
      if (leg) await this.store.upsert([leg], now).catch((e) => console.error('[store]', e));
      return leg;
    } catch (err) {
      if (!stored) throw err;
      this.log({ what: `flight ${id}`, fetchedAt: stored.fetchedAt, fromCache: true, stale: true, error: message(err) });
      return stored.leg;
    }
  }

  airport(code: string): Promise<AirportInfo | undefined> {
    return this.upstream.airport?.(code) ?? Promise.resolve(undefined);
  }

  /**
   * Fetches the part of [start, end) the store doesn't hold fresh, stores it, then answers
   * from the store. If the upstream fails, answers from whatever is stored and says so.
   */
  private async range(q: {
    kind: CoverageKind;
    subject: string;
    start: number;
    end: number;
    maxAge: number;
    what: string;
    fetch: (start: number, end: number) => Promise<FlightLeg[]>;
    read: () => Promise<FlightLeg[]>;
  }): Promise<FlightLeg[]> {
    const now = this.now();
    let gaps: Range[];
    let storedAt: number | undefined;
    try {
      ({ gaps, fetchedAt: storedAt } = await this.store.gaps(q.kind, q.subject, q.start, q.end, q.maxAge, now));
    } catch (err) {
      // The store is unavailable: behave like a plain upstream call.
      console.error('[store]', err);
      return q.fetch(q.start, q.end);
    }

    // The upstream can't reach back past `earliest`; those days are served from the store or not at all.
    const floor = this.upstream.earliest(now);
    gaps = gaps.map((g) => ({ start: Math.max(g.start, floor), end: g.end })).filter((g) => g.end > g.start);
    if (!gaps.length) {
      this.log({ what: q.what, fetchedAt: storedAt ?? now, fromCache: true });
      return q.read().catch(() => []);
    }

    // One call for everything missing: gaps are usually a single stretch at the recent end.
    const fetchStart = gaps[0]!.start;
    const fetchEnd = gaps[gaps.length - 1]!.end;
    let fetched: FlightLeg[];
    try {
      fetched = await q.fetch(fetchStart, fetchEnd);
    } catch (err) {
      const stored = await q.read().catch(() => []);
      if (!stored.length) throw err;
      this.log({ what: q.what, fetchedAt: storedAt ?? now, fromCache: true, stale: true, error: message(err) });
      return stored;
    }

    try {
      await this.store.upsert(fetched, now);
      await this.store.cover(q.kind, q.subject, fetchStart, fetchEnd, now);
      // A flight number typed as BA117 comes back as BAW117; later history lookups use the latter.
      if (q.kind === 'ident') {
        const idents = new Set(fetched.map((l) => l.ident));
        const [only] = idents;
        if (idents.size === 1 && only && only !== q.subject) await this.store.cover('ident', only, fetchStart, fetchEnd, now);
      }
    } catch (err) {
      console.error('[store]', err);
    }
    if (fetchStart <= q.start && fetchEnd >= q.end) return fetched;
    try {
      return await q.read();
    } catch {
      return fetched;
    }
  }

  private log(c: { what: string; fetchedAt: number; fromCache: boolean; stale?: boolean; error?: string }) {
    this.calls.push({ source: this.name, ...c, fetchedAt: new Date(c.fetchedAt).toISOString() });
  }
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Keep a little over the history window, so stored legs can fill days the upstream no longer reaches. */
export const RETAIN_MS = 30 * DAY;
