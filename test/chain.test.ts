import { describe, expect, it } from 'vitest';
import { analyseChain } from '../src/core/chain';
import type { FlightLeg } from '../src/core/types';

const A = { iata: 'AAA' };
const B = { iata: 'BBB' };
const leg = (id: string, from: typeof A, to: typeof A, so: string, ao: string, si: string, ai: string): FlightLeg => ({
  id,
  ident: id,
  origin: from,
  destination: to,
  scheduledOut: `2026-12-04T${so}:00Z`,
  actualOut: `2026-12-04T${ao}:00Z`,
  scheduledIn: `2026-12-04T${si}:00Z`,
  actualIn: `2026-12-04T${ai}:00Z`,
});

describe('analyseChain', () => {
  it('blames the target when the inbound was on time', () => {
    const r = analyseChain([leg('X1', A, B, '06:00', '06:00', '08:00', '07:55'), leg('X2', B, A, '09:00', '10:30', '11:00', '12:20')]);
    expect(r.sourceIndex).toBe(1);
    expect(r.sourceKind).toBe('departure');
    expect(r.legs[1]!.propagatedMin).toBe(0);
    expect(r.legs[1]!.originDelayMin).toBe(90);
    expect(r.legs[1]!.groundMin).toBe(155);
    expect(r.legs[1]!.plannedGroundMin).toBe(60);
  });

  it('follows a knock-on back to the leg that started it', () => {
    const r = analyseChain([
      leg('X1', A, B, '06:00', '07:30', '08:00', '09:30'),
      leg('X2', B, A, '09:00', '10:20', '11:00', '12:15'),
    ]);
    expect(r.sourceIndex).toBe(0);
    expect(r.legs[1]!.propagatedMin).toBe(75); // 09:30 + 45 min minimum turn − 09:00
  });

  it('uses the supplied minimum turnaround', () => {
    const legs = [leg('X1', A, B, '06:00', '06:00', '08:00', '08:30'), leg('X2', B, A, '09:00', '10:00', '11:00', '12:00')];
    expect(analyseChain(legs, () => 90).sourceIndex).toBe(0);
    expect(analyseChain(legs, () => 30).sourceIndex).toBe(1);
  });

  it('spots lateness gained in the air', () => {
    const r = analyseChain([
      leg('X1', A, B, '06:00', '06:05', '08:00', '09:10'),
      leg('X2', B, A, '09:00', '10:00', '11:00', '12:00'),
    ]);
    expect(r.sourceIndex).toBe(0);
    expect(r.sourceKind).toBe('enroute');
  });

  it('finds no source when the target is on time', () => {
    const r = analyseChain([leg('X1', A, B, '06:00', '07:00', '08:00', '09:00'), leg('X2', B, A, '11:00', '11:05', '13:00', '13:00')]);
    expect(r.sourceIndex).toBe(-1);
  });
});
