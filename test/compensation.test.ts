import { describe, expect, it } from 'vitest';
import type { CauseResult } from '../src/core/cause';
import { assessCompensation, schemesFor } from '../src/core/compensation';
import { findAirport } from '../src/core/geo';

const ap = (c: string) => findAirport(c)!;
const cause = (extraordinary: CauseResult['extraordinary']): CauseResult => ({
  kind: 'aircraft',
  confidence: 'medium',
  headline: '',
  reason: '',
  extraordinary,
});
const applies = (from: string, to: string, op?: string) =>
  Object.fromEntries(schemesFor(ap(from), ap(to), op).map((s) => [s.scheme, s.applies]));

describe('which scheme applies', () => {
  it('UK departures are covered by UK261 on any airline', () => {
    expect(applies('LHR', 'ICN', 'KAL')).toEqual({ UK261: true, EU261: false });
  });
  it('UK arrivals only on UK or EU airlines', () => {
    expect(applies('ICN', 'LHR', 'KAL')).toEqual({ UK261: false, EU261: false });
    expect(applies('JFK', 'LHR', 'BAW')).toEqual({ UK261: true, EU261: false });
    expect(applies('JFK', 'LHR', 'AFR')).toEqual({ UK261: true, EU261: false });
  });
  it('EU departures are covered by EU261 on any airline', () => {
    expect(applies('CDG', 'JFK', 'DAL')).toEqual({ UK261: false, EU261: true });
  });
  it('EU arrivals only on EU/EEA airlines', () => {
    expect(applies('JFK', 'CDG', 'AFR')).toEqual({ UK261: false, EU261: true });
    expect(applies('JFK', 'CDG', 'DAL')).toEqual({ UK261: false, EU261: false });
    expect(applies('JFK', 'CDG', 'BAW')).toEqual({ UK261: false, EU261: false });
  });
  it('EU→UK on an EU airline can be covered by both, UK→EU by both', () => {
    expect(applies('CDG', 'LHR', 'AFR')).toEqual({ UK261: true, EU261: true });
    expect(applies('LHR', 'CDG', 'BAW')).toEqual({ UK261: true, EU261: false });
    expect(applies('LHR', 'CDG', 'AFR')).toEqual({ UK261: true, EU261: true });
  });
  it('Switzerland, Norway and Iceland count for EU261', () => {
    expect(applies('ZRH', 'JFK')).toMatchObject({ EU261: true });
    expect(applies('KEF', 'JFK')).toMatchObject({ EU261: true });
  });
});

describe('amounts', () => {
  const base = { scheduledOut: '2026-12-04T10:00:00Z', scheduledIn: '2026-12-04T12:00:00Z', cause: cause('unlikely'), pArrival3h: 0.5 };
  const amount = (from: string, to: string, scheme: string, op?: string) =>
    assessCompensation({ ...base, origin: ap(from), destination: ap(to), operatorIcao: op }).schemes.find((s) => s.scheme === scheme)!;

  it('UK261 by distance band', () => {
    expect(amount('LHR', 'CDG', 'UK261').amount).toBe(220);
    expect(amount('LHR', 'ATH', 'UK261').amount).toBe(350);
    expect(amount('LHR', 'JFK', 'UK261')).toMatchObject({ amount: 520, reducedAmount: 260 });
  });
  it('EU261 by distance band, with intra-EU long flights at the middle rate', () => {
    expect(amount('CDG', 'FRA', 'EU261').amount).toBe(250);
    expect(amount('CDG', 'ATH', 'EU261').amount).toBe(400);
    expect(amount('CDG', 'JFK', 'EU261')).toMatchObject({ amount: 600, reducedAmount: 300 });
    expect(amount('HEL', 'LIS', 'EU261')).toMatchObject({ amount: 400, reducedAmount: undefined });
  });
});

describe('care, verdict and extraordinary circumstances', () => {
  it('meals are due at 4 hours on long flights and 2 on short ones', () => {
    const long = assessCompensation({ origin: ap('LHR'), destination: ap('ICN'), scheduledOut: '2026-12-04T18:50:00Z', scheduledIn: '2026-12-05T07:25:00Z', cause: cause('unlikely') });
    expect(long.care.thresholdMin).toBe(240);
    expect(long.care.dueFrom).toBe('2026-12-04T22:50:00.000Z');
    const short = assessCompensation({ origin: ap('LHR'), destination: ap('CDG'), scheduledOut: '2026-12-04T10:00:00Z', scheduledIn: '2026-12-04T12:15:00Z', expectedOut: '2026-12-04T12:30:00Z', cause: cause('unlikely') });
    expect(short.care.thresholdMin).toBe(120);
    expect(short.care.likely).toBe(true);
  });
  it('mentions a hotel when the departure moves to the next day', () => {
    const r = assessCompensation({ origin: ap('LHR'), destination: ap('CDG'), scheduledOut: '2026-12-04T22:00:00Z', scheduledIn: '2026-12-04T23:15:00Z', expectedOut: '2026-12-05T01:00:00Z', cause: cause('unclear') });
    expect(r.hotel).toMatch(/next calendar day/);
  });
  it('links the cause to extraordinary circumstances', () => {
    const mk = (e: CauseResult['extraordinary']) => assessCompensation({ origin: ap('LHR'), destination: ap('CDG'), scheduledOut: '2026-12-04T10:00:00Z', scheduledIn: '2026-12-04T11:15:00Z', cause: cause(e) }).extraordinary;
    expect(mk('likely')).toMatch(/remove the right to compensation/);
    expect(mk('unlikely')).toMatch(/normally be owed/);
  });
  it('says plainly when no scheme applies', () => {
    const r = assessCompensation({ origin: ap('ICN'), destination: ap('NRT'), scheduledOut: '2026-12-04T10:00:00Z', scheduledIn: '2026-12-04T12:15:00Z', pArrival3h: 0.9, cause: cause('unlikely') });
    expect(r.verdict).toMatch(/Neither UK261 nor EU261/);
  });
});
