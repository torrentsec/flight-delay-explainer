import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { explain } from '../src/core/explain';
import type { FlightLeg } from '../src/core/types';
import { DEMO_FIXTURE, DEMO_NOW } from '../src/fixtures/demo';
import { fixtureProviders } from '../src/providers/fixture';
import type { FlightRangeSource, SourceCall } from '../src/providers/interfaces';
import { FlightStore, uncovered } from '../src/worker/store';
import { StoredFlightData } from '../src/worker/stored';

/** Just enough of D1 over node:sqlite to run the real migration and queries. */
function d1(): D1Database {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(fileURLToPath(new URL('../migrations/0001_flight_store.sql', import.meta.url).href), 'utf8'));
  const prepare = (sql: string, args: unknown[] = []): D1PreparedStatement => {
    const stmt = {
      bind: (...a: unknown[]) => prepare(sql, a),
      first: async () => (db.prepare(sql).get(...(args as never[])) as unknown) ?? null,
      all: async () => ({ results: db.prepare(sql).all(...(args as never[])) }),
      run: async () => (db.prepare(sql).run(...(args as never[])), { success: true }),
    };
    return stmt as unknown as D1PreparedStatement;
  };
  return {
    prepare: (sql: string) => prepare(sql),
    batch: async (stmts: D1PreparedStatement[]) => Promise.all(stmts.map((s) => s.run())),
  } as unknown as D1Database;
}

const H = 3600_000;
const T0 = Date.parse('2026-12-04T12:00:00Z');

/** An upstream that records every window it's asked for. */
class FakeUpstream implements FlightRangeSource {
  readonly name = 'Fake';
  asked: string[] = [];
  fail = false;
  constructor(private legs: FlightLeg[]) {}
  private pick(kind: string, s: number, e: number, match: (l: FlightLeg) => boolean) {
    this.asked.push(`${kind} ${new Date(s).toISOString()}..${new Date(e).toISOString()}`);
    if (this.fail) return Promise.reject(new Error('HTTP 429'));
    return Promise.resolve(
      this.legs.filter((l) => match(l) && Date.parse(l.scheduledOut!) >= s && Date.parse(l.scheduledOut!) < e).map((l) => structuredClone(l)),
    );
  }
  identRange = (ident: string, s: number, e: number) => this.pick('ident', s, e, (l) => l.ident === ident || l.identIata === ident);
  registrationRange = (reg: string, s: number, e: number) => this.pick('reg', s, e, (l) => l.registration === reg);
  departuresRange = (ap: string, s: number, e: number) => this.pick('dep', s, e, (l) => l.origin.icao === ap);
  flightById = async (id: string) => {
    this.asked.push(`id ${id}`);
    return this.legs.find((l) => l.id === id);
  };
  earliest = (now: number) => now - 10 * 24 * H;
}

const leg = (id: string, ident: string, out: number, extra: Partial<FlightLeg> = {}): FlightLeg => ({
  id,
  ident,
  identIata: ident.replace(/^BAW/, 'BA'),
  origin: { icao: 'EGLL', iata: 'LHR' },
  destination: { icao: 'KJFK', iata: 'JFK' },
  registration: 'G-ABCD',
  scheduledOut: new Date(out).toISOString(),
  scheduledIn: new Date(out + 8 * H).toISOString(),
  ...extra,
});

// BAW117 once a day for 14 days, all landed except today's.
const history = Array.from({ length: 15 }, (_, i) => {
  const out = T0 - (14 - i) * 24 * H;
  return leg(`BAW117-${i}`, 'BAW117', out, i < 14 ? { actualOut: new Date(out).toISOString(), actualIn: new Date(out + 8 * H).toISOString() } : {});
});

describe('uncovered', () => {
  it('returns the parts no range covers', () => {
    expect(uncovered(0, 100, [])).toEqual([{ start: 0, end: 100 }]);
    expect(uncovered(0, 100, [{ start: 20, end: 40 }, { start: 30, end: 60 }])).toEqual([
      { start: 0, end: 20 },
      { start: 60, end: 100 },
    ]);
    expect(uncovered(0, 100, [{ start: -10, end: 200 }])).toEqual([]);
  });
});

describe('StoredFlightData', () => {
  const setup = () => {
    let now = T0;
    const up = new FakeUpstream(history);
    const calls: SourceCall[] = [];
    const store = new FlightStore(d1());
    const p = new StoredFlightData(up, store, calls, () => now);
    return { up, calls, store, p, tick: (ms: number) => (now += ms) };
  };

  it('fetches only the part of a history window it has not stored', async () => {
    const { up, p } = setup();
    const before = new Date(T0).toISOString();
    expect(await p.recentFlights('BAW117', 5, before)).toHaveLength(5);
    expect(up.asked).toHaveLength(1);

    // A longer window fetches only the older days, and only back as far as the upstream reaches.
    up.asked = [];
    expect(await p.recentFlights('BAW117', 14, before)).toHaveLength(10);
    expect(up.asked).toEqual([`ident ${new Date(T0 - 10 * 24 * H).toISOString()}..${new Date(T0 - 5 * 24 * H).toISOString()}`]);

    // Asking again makes no call at all.
    up.asked = [];
    expect(await p.recentFlights('BAW117', 14, before)).toHaveLength(10);
    expect(up.asked).toEqual([]);
  });

  it('shares stored legs between the IATA and ICAO flight numbers', async () => {
    const { up, p } = setup();
    expect(await p.flightsByIdent('BA117', '2026-12-04')).toHaveLength(1);
    up.asked = [];
    // The day before and the day itself are already covered under BAW117 too.
    await p.recentFlights('BAW117', 2, new Date(T0 + H).toISOString());
    expect(up.asked).toHaveLength(1);
    expect(up.asked[0]).toContain(`..2026-12-03T00:00:00.000Z`);
  });

  it('refetches live windows after 3 minutes but never refetches settled ones', async () => {
    const { up, p, tick } = setup();
    await p.flightsByIdent('BAW117', '2026-12-04');
    await p.recentFlights('BAW117', 10, new Date(T0).toISOString());
    up.asked = [];
    tick(4 * 60_000);
    await p.flightsByIdent('BAW117', '2026-12-04');
    expect(up.asked).toHaveLength(1);
    // Seven hours later the history's last 36 hours are refetched; the days before that never are.
    up.asked = [];
    tick(7 * H);
    await p.recentFlights('BAW117', 10, new Date(T0).toISOString());
    expect(up.asked).toHaveLength(1);
    const [from] = up.asked[0]!.slice('ident '.length).split('..');
    expect(Date.parse(from!)).toBeGreaterThanOrEqual(T0 - 36 * H);
  });

  it('serves a landed leg by id without asking the upstream', async () => {
    const { up, p } = setup();
    await p.recentFlights('BAW117', 5, new Date(T0).toISOString());
    up.asked = [];
    expect((await p.flightById('BAW117-12'))?.actualIn).toBeDefined();
    expect(up.asked).toEqual([]);
  });

  it('falls back to stored legs when the upstream fails, and says so', async () => {
    const { up, p, calls, tick } = setup();
    await p.flightsByIdent('BAW117', '2026-12-04');
    tick(10 * 60_000);
    up.fail = true;
    expect(await p.flightsByIdent('BAW117', '2026-12-04')).toHaveLength(1);
    expect(calls.at(-1)).toMatchObject({ stale: true, fromCache: true, error: 'HTTP 429' });
  });

  it('reuses legs from one query in another: departures stored by an ident query', async () => {
    const { up, p } = setup();
    await p.recentFlights('BAW117', 5, new Date(T0).toISOString());
    up.asked = [];
    // The departures window is fetched (it's never been asked), but the result includes what's stored.
    const deps = await p.airportDepartures('EGLL', new Date(T0 - 2 * 24 * H - H).toISOString(), new Date(T0 - 2 * 24 * H + H).toISOString());
    expect(deps.map((d) => d.id)).toEqual(['BAW117-12']);
    expect(up.asked).toHaveLength(1);
  });
});

describe('Demo flight through the store', () => {
  it('gives the same answer as reading the fixture directly', async () => {
    const now = Date.parse(DEMO_NOW);
    const all = [...DEMO_FIXTURE.flights, ...DEMO_FIXTURE.history, ...Object.values(DEMO_FIXTURE.departures).flat()];
    const up = new FakeUpstream(all);
    up.departuresRange = (ap: string, s: number, e: number) =>
      Promise.resolve((DEMO_FIXTURE.departures[ap] ?? []).filter((l) => Date.parse(l.scheduledOut!) >= s && Date.parse(l.scheduledOut!) < e));
    up.earliest = () => 0;
    const direct = await explain({ flight: 'XX303', date: '2026-12-04' }, fixtureProviders(DEMO_FIXTURE), { now });
    const stored = await explain(
      { flight: 'XX303', date: '2026-12-04' },
      { ...fixtureProviders(DEMO_FIXTURE), flights: new StoredFlightData(up, new FlightStore(d1()), [], () => now) },
      { now },
    );
    expect(stored.cause?.kind).toBe(direct.cause?.kind);
    expect(stored.timeline.map((r) => r.ident)).toEqual(direct.timeline.map((r) => r.ident));
    expect(stored.departure?.departure?.p50).toBe(direct.departure?.departure?.p50);
  });
});
