import { describe, expect, it } from 'vitest';
import { empirical, forecastDeparture, mulberry32, quantile } from '../src/core/forecast';

const base = {
  scheduledOut: '2026-12-04T10:00:00Z',
  scheduledIn: '2026-12-04T12:00:00Z',
  turnaroundMin: [50, 55, 60, 60, 65, 70],
  blockMin: [115, 118, 120, 122, 125],
};

describe('forecast helpers', () => {
  it('quantile interpolates', () => {
    expect(quantile([0, 10], 0.5)).toBe(5);
    expect(quantile([1, 2, 3, 4, 5], 0.9)).toBeCloseTo(4.6);
  });
  it('the PRNG is repeatable', () => {
    const a = mulberry32(7);
    const b = mulberry32(7);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
  });
  it('empirical keeps a bandwidth floor', () => {
    expect(empirical([60, 60, 60])!.bandwidth).toBe(3);
    expect(empirical([])).toBeUndefined();
  });
});

describe('forecastDeparture', () => {
  it('is near-certain when the inbound is already in with lots of time', () => {
    const r = forecastDeparture({ ...base, newOut: '2026-12-04T11:00:00Z', inbound: { actualIn: '2026-12-04T09:00:00Z', gateToGateMin: [] } });
    expect(r.pDepartByNewTime).toBeGreaterThan(0.99);
    expect(r.departure!.p50).toBe('2026-12-04T11:00:00.000Z'); // waits for the announced time
    expect(r.turnTooShort).toBe(false);
  });

  it('is near-impossible when the new time needs a turnaround shorter than any seen', () => {
    const r = forecastDeparture({ ...base, newOut: '2026-12-04T11:00:00Z', inbound: { actualIn: '2026-12-04T10:40:00Z', gateToGateMin: [] } });
    expect(r.pDepartByNewTime).toBeLessThan(0.01);
    expect(r.turnTooShort).toBe(true);
    expect(r.requiredTurnMin).toBe(20);
  });

  it('is about even when the new time sits at the median turnaround', () => {
    const r = forecastDeparture({ ...base, newOut: '2026-12-04T11:00:00Z', inbound: { actualIn: '2026-12-04T10:00:00Z', gateToGateMin: [] } });
    expect(r.pDepartByNewTime).toBeGreaterThan(0.35);
    expect(r.pDepartByNewTime).toBeLessThan(0.65);
  });

  it('adds inbound flight time when the inbound is still airborne', () => {
    const r = forecastDeparture({
      ...base,
      inbound: { actualOut: '2026-12-04T07:00:00Z', gateToGateMin: [118, 120, 122] },
    });
    // Inbound in ≈ 09:00, ready ≈ 10:00, which is the schedule.
    expect(r.inboundArrival!.p50.slice(11, 16)).toMatch(/^0(8:5\d|9:0\d)$/);
    expect(r.departure!.p90 > r.departure!.p10).toBe(true);
    expect(r.pDepartByNewTime).toBeUndefined();
  });

  it('turns departure into arrival delay probabilities', () => {
    const r = forecastDeparture({ ...base, actualOut: '2026-12-04T13:00:00Z' });
    expect(r.method).toBe('departed');
    expect(r.pArrivalDelayAtLeast.h3).toBeGreaterThan(0.4);
    expect(r.pArrivalDelayAtLeast.h3).toBeLessThan(0.6);
    expect(r.pArrivalDelayAtLeast.h2).toBe(1);
    expect(r.departureFor3h).toBe('2026-12-04T13:00:00.000Z');
  });

  it('gives up honestly without turnaround history', () => {
    const r = forecastDeparture({ ...base, turnaroundMin: [], inbound: { actualIn: '2026-12-04T09:00:00Z', gateToGateMin: [] } });
    expect(r.method).toBe('insufficient');
    expect(r.notes.join(' ')).toMatch(/turnaround/);
  });
});

describe('quantile dots', () => {
  it('gives 20 ordered departure and arrival-delay quantiles that bracket the 80% range', async () => {
    const { forecastDeparture, DOT_COUNT } = await import('../src/core/forecast');
    const r = forecastDeparture({
      scheduledOut: '2026-12-04T18:50:00Z',
      scheduledIn: '2026-12-05T07:25:00Z',
      newOut: '2026-12-04T21:00:00Z',
      inbound: { actualOut: '2026-12-04T04:29:00Z', gateToGateMin: [880, 885, 890, 892, 878, 895] },
      turnaroundMin: [108, 115, 118, 120, 122, 125],
      blockMin: [703, 710, 716, 720, 722],
    });
    expect(r.departureDots).toHaveLength(DOT_COUNT);
    expect(r.arrivalDelayDots).toHaveLength(DOT_COUNT);
    const t = r.departureDots!.map((d) => Date.parse(d));
    expect(t.every((x, i) => i === 0 || x >= t[i - 1]!)).toBe(true);
    expect(t[1]!).toBeLessThanOrEqual(Date.parse(r.departure!.p10) + 60_000);
    expect(t[18]!).toBeGreaterThanOrEqual(Date.parse(r.departure!.p90) - 60_000);
  });
});
