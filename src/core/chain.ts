import type { FlightLeg } from './types';
import { addMinutes, minutesBetween } from './time';

/** Lateness smaller than this is treated as normal noise. */
export const LATE_THRESHOLD_MIN = 15;
/** Extra minutes gained in the air that count as an en-route problem (holding, flow control). */
export const ENROUTE_THRESHOLD_MIN = 30;
/** Fallback minimum turnaround when no history is available. */
export const DEFAULT_MIN_TURN_MIN = 45;
/** Assumed taxi-in when only a landing time is known. */
const TAXI_IN_MIN = 8;

export type TimeQuality = 'actual' | 'estimated' | 'missing';

export interface LegAnalysis {
  leg: FlightLeg;
  out?: string;
  outQuality: TimeQuality;
  in?: string;
  inQuality: TimeQuality;
  departureDelayMin?: number;
  arrivalDelayMin?: number;
  /** Ground time before this leg, from the previous leg's gate arrival. */
  groundMin?: number;
  plannedGroundMin?: number;
  /** Departure delay that the late inbound alone would explain. */
  propagatedMin?: number;
  /** Departure delay not explained by the inbound. */
  originDelayMin?: number;
  /** Minutes lost between gate departure and gate arrival compared with the schedule. */
  enrouteGainMin?: number;
}

export interface ChainResult {
  legs: LegAnalysis[];
  /** Index of the first leg where lateness appears, or -1 if none did. */
  sourceIndex: number;
  sourceKind?: 'departure' | 'enroute';
  /** True if the walk stopped because data ran out, not because the limits were reached. */
  truncated: boolean;
}

export function bestOut(leg: FlightLeg): { t?: string; q: TimeQuality } {
  if (leg.actualOut) return { t: leg.actualOut, q: 'actual' };
  if (leg.actualOff) return { t: addMinutes(leg.actualOff, -15), q: 'estimated' };
  if (leg.estimatedOut) return { t: leg.estimatedOut, q: 'estimated' };
  return { q: 'missing' };
}

export function bestIn(leg: FlightLeg): { t?: string; q: TimeQuality } {
  if (leg.actualIn) return { t: leg.actualIn, q: 'actual' };
  // A landing time is real data; gate arrival follows a few minutes later.
  if (leg.actualOn) return { t: addMinutes(leg.actualOn, TAXI_IN_MIN), q: 'actual' };
  if (leg.estimatedIn) return { t: leg.estimatedIn, q: 'estimated' };
  if (leg.estimatedOn) return { t: addMinutes(leg.estimatedOn, TAXI_IN_MIN), q: 'estimated' };
  return { q: 'missing' };
}

/**
 * Analyses an aircraft's rotation, oldest leg first and the target flight last,
 * and finds the leg where the lateness that reached the target first appeared.
 *
 * `minTurnMin(i)` gives the shortest realistic turnaround before leg i
 * (for example the minimum seen in recent history).
 */
export function analyseChain(
  legs: FlightLeg[],
  minTurnMin: (index: number) => number | undefined = () => undefined,
  truncated = false,
): ChainResult {
  const out: LegAnalysis[] = legs.map((leg) => {
    const o = bestOut(leg);
    const i = bestIn(leg);
    const departureDelayMin = minutesBetween(leg.scheduledOut, o.t);
    const arrivalDelayMin = minutesBetween(leg.scheduledIn, i.t);
    return {
      leg,
      out: o.t,
      outQuality: o.q,
      in: i.t,
      inQuality: i.q,
      departureDelayMin,
      arrivalDelayMin,
      enrouteGainMin:
        departureDelayMin !== undefined && arrivalDelayMin !== undefined
          ? arrivalDelayMin - Math.max(0, departureDelayMin)
          : undefined,
    };
  });

  for (let i = 0; i < out.length; i++) {
    const cur = out[i]!;
    const prev = out[i - 1];
    if (prev) {
      cur.groundMin = minutesBetween(prev.in, cur.out);
      cur.plannedGroundMin = minutesBetween(prev.leg.scheduledIn, cur.leg.scheduledOut);
      if (prev.in && cur.leg.scheduledOut) {
        const minTurn = minTurnMin(i) ?? Math.min(DEFAULT_MIN_TURN_MIN, cur.plannedGroundMin ?? DEFAULT_MIN_TURN_MIN);
        const readyBy = addMinutes(prev.in, minTurn);
        cur.propagatedMin = Math.max(0, minutesBetween(cur.leg.scheduledOut, readyBy)!);
      }
    }
    if (cur.departureDelayMin !== undefined) {
      cur.originDelayMin = cur.departureDelayMin - (cur.propagatedMin ?? 0);
    }
  }

  // Work backwards from the target: while the delay is mostly inherited from the inbound,
  // step back a leg; stop at the leg whose own lateness can't be explained by the one before.
  let sourceIndex = -1;
  let sourceKind: ChainResult['sourceKind'];
  let i = out.length - 1;
  if ((out[i]?.departureDelayMin ?? 0) >= LATE_THRESHOLD_MIN) {
    while (i >= 0) {
      const a = out[i]!;
      const inherited = a.propagatedMin ?? 0;
      const own = a.originDelayMin ?? 0;
      if (i > 0 && inherited >= LATE_THRESHOLD_MIN && inherited >= own) {
        const prev = out[i - 1]!;
        if ((prev.enrouteGainMin ?? 0) >= ENROUTE_THRESHOLD_MIN && (prev.departureDelayMin ?? 0) < LATE_THRESHOLD_MIN) {
          sourceIndex = i - 1;
          sourceKind = 'enroute';
          break;
        }
        i--;
        continue;
      }
      if (own >= LATE_THRESHOLD_MIN) {
        sourceIndex = i;
        sourceKind = 'departure';
      }
      break;
    }
  }

  return { legs: out, sourceIndex, sourceKind, truncated };
}
