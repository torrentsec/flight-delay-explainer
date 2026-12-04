import { describe, expect, it } from 'vitest';
import { explain, formatLocal } from '../src/core/explain';
import { DEMO_FIXTURE, DEMO_NOW } from '../src/fixtures/demo';
import { fixtureProviders } from '../src/providers/fixture';

describe('Demo flight XX303 LHR→ICN, 4 Dec 2026 (fixture)', async () => {
  const report = await explain({ flight: 'XX303', date: '2026-12-04' }, fixtureProviders(DEMO_FIXTURE), {
    now: Date.parse(DEMO_NOW),
  });
  const tz = 'Europe/London';

  it('finds the flight and the airline\'s new time', () => {
    expect(report.found).toBe(true);
    expect(report.flight?.newOut).toBe('2026-12-04T21:00:00Z');
    expect(report.flight?.newOutFrom).toBe('airline');
  });

  it('walks back through XX302 and XX301 on DEMO01', () => {
    expect(report.timeline.map((r) => r.ident)).toEqual(['XX301', 'XX302', 'XX303']);
    const xx302 = report.timeline[1]!;
    expect(xx302.departureDelayMin).toBe(169);
    expect(xx302.isSource).toBe(true);
    // The inbound XX301 arrived before its scheduled 06:30 KST.
    expect(report.timeline[0]!.arrivalDelayMin).toBeLessThan(0);
  });

  it('blames an aircraft- or airline-specific delay at ICN, carried through as a knock-on', () => {
    expect(report.cause?.kind).toBe('knock-on');
    expect(report.cause?.origin?.kind).toBe('aircraft');
    expect(report.cause?.origin?.airport).toBe('ICN');
    expect(report.cause?.origin?.confidence).toBe('medium');
    expect(report.cause?.headline).toMatch(/^Most likely/);
    expect(report.cause?.extraordinary).toBe('unlikely');
  });

  it('rates departing by 21:00 as unlikely and expects roughly 21:15–21:45', () => {
    const d = report.departure!;
    expect(d.method).toBe('monte-carlo');
    expect(d.pDepartByNewTime).toBeLessThan(0.2);
    const p50 = formatLocal(d.departure!.p50, tz);
    expect(p50 >= '21:10' && p50 <= '21:30').toBe(true);
    expect(formatLocal(d.departure!.p10, tz) >= '21:00').toBe(true);
    expect(formatLocal(d.departure!.p90, tz) <= '21:55').toBe(true);
    // 21:00 needs a turnaround shorter than any seen recently (1h48m).
    expect(d.shortestTurnSeenMin).toBe(108);
    expect(d.turnTooShort).toBe(true);
  });

  it('puts the arrival delay under 3 hours, so UK261 compensation is unlikely', () => {
    const c = report.compensation!;
    expect(c.schemes.find((s) => s.scheme === 'UK261')?.applies).toBe(true);
    expect(c.schemes.find((s) => s.scheme === 'EU261')?.applies).toBe(false);
    expect(c.band).toBe('long');
    expect(c.pArrival3h).toBeLessThan(0.15);
    expect(c.verdict).toMatch(/£260.*£520/);
    // Only a departure after about 22:15 would push the arrival past 3 hours late.
    const threshold = formatLocal(report.departure!.departureFor3h, tz);
    expect(threshold >= '22:10' && threshold <= '22:30').toBe(true);
  });

  it('notes where the data runs out', () => {
    expect(report.gaps.some((g) => g.includes('before XX301'))).toBe(true);
  });
});
