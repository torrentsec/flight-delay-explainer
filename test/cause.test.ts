import { describe, expect, it } from 'vitest';
import { analyseChain } from '../src/core/chain';
import type { AirportStats } from '../src/core/cause';
import { classifyCause, classifyOrigin, severeWeather } from '../src/core/cause';
import type { FlightLeg, Metar } from '../src/core/types';

const leg = (id: string, so: string, ao: string, si: string, ai: string, from = 'AAA', to = 'BBB'): FlightLeg => ({
  id,
  ident: id,
  origin: { iata: from },
  destination: { iata: to },
  scheduledOut: `2026-12-04T${so}:00Z`,
  actualOut: `2026-12-04T${ao}:00Z`,
  scheduledIn: `2026-12-04T${si}:00Z`,
  actualIn: `2026-12-04T${ai}:00Z`,
});

const lateAtOrigin = analyseChain([leg('IN', '05:00', '05:00', '07:00', '06:50', 'CCC', 'AAA'), leg('T', '08:00', '10:00', '10:00', '12:00')]);
const stats = (late: number, total: number): AirportStats => ({ airport: 'AAA', windowStart: '', windowEnd: '', total, late });
const calm: Metar[] = [{ station: 'XXXX', time: '2026-12-04T08:00:00Z', raw: '', visibilityM: 9999, windKt: 5 }];
const storm: Metar[] = [{ station: 'XXXX', time: '2026-12-04T08:00:00Z', raw: '', visibilityM: 3000, windKt: 20, weather: '+TSRA' }];
const fog: Metar[] = [{ station: 'XXXX', time: '2026-12-04T08:00:00Z', raw: '', visibilityM: 200, weather: 'FG' }];

describe('classifyOrigin', () => {
  const a = lateAtOrigin.legs[1]!;
  it('aircraft-specific when the rest of the airport ran normally', () => {
    const f = classifyOrigin(a, stats(2, 20), calm);
    expect(f.kind).toBe('aircraft');
    expect(f.confidence).toBe('medium');
  });
  it('airport-wide when many departures were late and the weather was fine', () => {
    expect(classifyOrigin(a, stats(10, 20), calm)).toMatchObject({ kind: 'airport', confidence: 'medium' });
    expect(classifyOrigin(a, stats(14, 20), calm)).toMatchObject({ kind: 'airport', confidence: 'high' });
  });
  it('weather when many departures were late in bad weather', () => {
    expect(classifyOrigin(a, stats(12, 20), storm)).toMatchObject({ kind: 'weather', confidence: 'high' });
    expect(classifyOrigin(a, stats(6, 20), fog)).toMatchObject({ kind: 'weather', confidence: 'medium' });
  });
  it('low confidence without enough other departures', () => {
    expect(classifyOrigin(a, undefined, calm)).toMatchObject({ kind: 'aircraft', confidence: 'low' });
    expect(classifyOrigin(a, stats(1, 3), storm)).toMatchObject({ kind: 'weather', confidence: 'low' });
  });
});

describe('classifyCause', () => {
  it('reports a knock-on with the origin cause', () => {
    const chain = analyseChain([leg('X1', '06:00', '08:00', '08:00', '10:00'), leg('X2', '09:00', '10:50', '11:00', '12:50', 'BBB', 'AAA')]);
    const c = classifyCause(chain, () => ({ kind: 'weather', confidence: 'high', airport: 'AAA', reason: 'Storms.' }));
    expect(c.kind).toBe('knock-on');
    expect(c.origin?.ident).toBe('X1');
    expect(c.extraordinary).toBe('likely');
    expect(c.headline).toMatch(/^Most likely/);
  });
  it('says so when the flight is on time', () => {
    const chain = analyseChain([leg('X1', '06:00', '06:05', '08:00', '08:00')]);
    expect(classifyCause(chain, () => ({ kind: 'unknown', confidence: 'low', reason: '' })).kind).toBe('none');
  });
  it('is unknown with no departure time', () => {
    const chain = analyseChain([{ id: 'X', ident: 'X', origin: {}, destination: {} }]);
    expect(classifyCause(chain, () => ({ kind: 'unknown', confidence: 'low', reason: '' })).kind).toBe('unknown');
  });
});

describe('severeWeather', () => {
  it('recognises the conditions that slow operations', () => {
    expect(severeWeather(calm)).toEqual([]);
    expect(severeWeather(storm)).toContain('thunderstorms');
    expect(severeWeather(fog)).toContain('fog or very low visibility');
    expect(severeWeather([{ station: 'X', time: '', raw: '', gustKt: 45 }])).toContain('strong wind');
    expect(severeWeather([{ station: 'X', time: '', raw: '', weather: '-SN' }])).toContain('snow or ice pellets');
  });
});
