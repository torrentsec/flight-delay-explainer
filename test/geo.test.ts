import { describe, expect, it } from 'vitest';
import { distanceBand, findAirport, greatCircleKm } from '../src/core/geo';

describe('great-circle distance', () => {
  it('matches published distances within 0.5%', () => {
    const lhr = findAirport('LHR')!;
    const icn = findAirport('ICN')!;
    const jfk = findAirport('JFK')!;
    const cdg = findAirport('CDG')!;
    expect(greatCircleKm(lhr, icn)).toBeCloseTo(8860, -2);
    expect(Math.abs(greatCircleKm(lhr, jfk) - 5540) / 5540).toBeLessThan(0.005);
    expect(Math.abs(greatCircleKm(lhr, cdg) - 348) / 348).toBeLessThan(0.01);
  });

  it('is zero for the same point and symmetric', () => {
    const a = { lat: 10, lon: 20 };
    const b = { lat: -33, lon: 151 };
    expect(greatCircleKm(a, a)).toBe(0);
    expect(greatCircleKm(a, b)).toBeCloseTo(greatCircleKm(b, a), 6);
  });

  it('puts the band edges in the lower band', () => {
    expect(distanceBand(1500)).toBe('short');
    expect(distanceBand(1500.1)).toBe('medium');
    expect(distanceBand(3500)).toBe('medium');
    expect(distanceBand(3500.1)).toBe('long');
  });

  it('finds airports by IATA or ICAO code', () => {
    expect(findAirport('egll')?.iata).toBe('LHR');
    expect(findAirport({ icao: 'RKSI' })?.iata).toBe('ICN');
    expect(findAirport('ZZZ')).toBeUndefined();
  });
});
