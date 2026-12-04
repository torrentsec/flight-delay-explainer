import { MIN, isoFromMs, ms } from './time';

/** Small, fast seeded PRNG so results are repeatable for the same inputs. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normal(rand: () => number): number {
  const u = Math.max(rand(), 1e-12);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
}

export function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

export interface Empirical {
  values: number[];
  /** Kernel bandwidth in minutes. */
  bandwidth: number;
}

/**
 * A smoothed empirical distribution (Silverman's rule), so a dozen observations
 * give a continuous range rather than a dozen spikes. The bandwidth floor keeps
 * tight samples from claiming more precision than minute-level data supports.
 */
export function empirical(values: number[], minBandwidth = 3): Empirical | undefined {
  const v = values.filter((x) => Number.isFinite(x));
  if (v.length === 0) return undefined;
  const mean = v.reduce((s, x) => s + x, 0) / v.length;
  const sd = Math.sqrt(v.reduce((s, x) => s + (x - mean) ** 2, 0) / Math.max(1, v.length - 1));
  const sorted = [...v].sort((a, b) => a - b);
  const iqr = quantile(sorted, 0.75) - quantile(sorted, 0.25);
  const spread = Math.min(sd, iqr > 0 ? iqr / 1.34 : sd) || sd;
  const h = 0.9 * spread * v.length ** -0.2;
  return { values: v, bandwidth: Math.max(minBandwidth, h) };
}

function draw(d: Empirical, rand: () => number): number {
  const x = d.values[Math.floor(rand() * d.values.length)]!;
  return x + normal(rand) * d.bandwidth;
}

export interface ForecastInput {
  /** The target flight's original scheduled gate departure. */
  scheduledOut: string;
  scheduledIn: string;
  /** The airline's current departure estimate, if different from the schedule. */
  newOut?: string;
  /** Set if the target has already pushed back: no forecast needed for departure. */
  actualOut?: string;
  inbound?: {
    actualOut?: string;
    /** Best guess at inbound departure if it hasn't left yet. */
    estimatedOut?: string;
    actualIn?: string;
    /** The airline's or provider's own gate-arrival estimate, used only when history is missing. */
    estimatedIn?: string;
    gateToGateMin: number[];
  };
  turnaroundMin: number[];
  /** Recent gate-to-gate times of the target flight number. */
  blockMin: number[];
  /** The scheduled block, used only if there is no history. */
  scheduledBlockMin?: number;
  draws?: number;
  seed?: number;
}

export interface Range {
  p10: string;
  p50: string;
  p90: string;
}

export interface ForecastResult {
  method: 'monte-carlo' | 'departed' | 'insufficient';
  draws: number;
  /** P(gate departure at or before the airline's new time). */
  pDepartByNewTime?: number;
  departure?: Range;
  arrival?: Range;
  /** Probability that the arrival delay reaches 2/3/4 hours. */
  pArrivalDelayAtLeast: { h2?: number; h3?: number; h4?: number };
  arrivalDelayMin?: { p10: number; p50: number; p90: number };
  /** The latest departure that still keeps the arrival delay under 3 hours, at median block time. */
  departureFor3h?: string;
  /** Turnaround the new time requires, in minutes, at the median inbound arrival. */
  requiredTurnMin?: number;
  shortestTurnSeenMin?: number;
  turnTooShort: boolean;
  inboundArrival?: Range;
  /**
   * 20 evenly spaced quantiles (2.5%, 7.5%, …, 97.5%) of the gate departure, for a quantile
   * dotplot: each value stands for a 1-in-20 outcome (Kay et al., CHI 2016).
   */
  departureDots?: string[];
  /** The same 20 quantiles of the arrival delay, in minutes. */
  arrivalDelayDots?: number[];
  notes: string[];
}

export const DOT_COUNT = 20;
const dotQuantiles = (sorted: number[]) =>
  Array.from({ length: DOT_COUNT }, (_, i) => quantile(sorted, (i + 0.5) / DOT_COUNT));

const toRange = (sorted: number[]): Range => ({
  p10: isoFromMs(quantile(sorted, 0.1)),
  p50: isoFromMs(quantile(sorted, 0.5)),
  p90: isoFromMs(quantile(sorted, 0.9)),
});

/**
 * Simulates the turnaround: inbound gate arrival, plus a turnaround drawn from recent history,
 * gives the earliest ready time. The aircraft departs at that time or at the airline's announced
 * time, whichever is later. Adding a recent block time gives the arrival.
 */
export function forecastDeparture(input: ForecastInput): ForecastResult {
  const N = input.draws ?? 5000;
  const rand = mulberry32(input.seed ?? 42);
  const notes: string[] = [];
  const sched = ms(input.scheduledOut)!;
  const schedIn = ms(input.scheduledIn)!;
  const floor = Math.max(sched, ms(input.newOut) ?? sched);

  const block =
    empirical(input.blockMin) ??
    (input.scheduledBlockMin !== undefined ? empirical([input.scheduledBlockMin], 10) : undefined);
  if (!input.blockMin.length) notes.push('No recent block times for this flight; using the scheduled block, which usually includes slack.');

  let departures: number[];
  let inboundIns: number[] | undefined;
  let turn: Empirical | undefined;
  const result: ForecastResult = { method: 'monte-carlo', draws: N, pArrivalDelayAtLeast: {}, turnTooShort: false, notes };

  if (input.actualOut) {
    result.method = 'departed';
    departures = [ms(input.actualOut)!];
  } else {
    turn = empirical(input.turnaroundMin);
    const ib = input.inbound;
    const gtg = ib ? empirical(ib.gateToGateMin) : undefined;
    const ibOut = ms(ib?.actualOut ?? ib?.estimatedOut);
    let drawInboundIn: (() => number) | undefined;
    if (ib?.actualIn) {
      const t = ms(ib.actualIn)!;
      drawInboundIn = () => t;
    } else if (ibOut !== undefined && gtg) {
      drawInboundIn = () => ibOut + draw(gtg, rand) * MIN;
      if (!ib?.actualOut) notes.push('The inbound flight has not departed yet; its departure time is an estimate.');
    } else if (ib?.estimatedIn) {
      const t = ms(ib.estimatedIn)!;
      const spread = empirical([0], 15)!;
      drawInboundIn = () => t + draw(spread, rand) * MIN;
      notes.push('No recent history for the inbound route; using the published inbound arrival estimate with a ±15 min spread.');
    }

    if (!drawInboundIn || !turn) {
      result.method = 'insufficient';
      if (!drawInboundIn) notes.push('Not enough data on the inbound aircraft to estimate when it will be ready.');
      if (!turn) notes.push('No recent turnaround history for this rotation.');
      return result;
    }

    departures = new Array(N);
    inboundIns = new Array(N);
    let onTime = 0;
    for (let i = 0; i < N; i++) {
      const inbound = drawInboundIn();
      const ready = inbound + Math.max(0, draw(turn, rand)) * MIN;
      inboundIns[i] = inbound;
      departures[i] = Math.max(ready, floor);
      if (ready <= floor) onTime++;
    }
    if (input.newOut) result.pDepartByNewTime = onTime / N;
    inboundIns.sort((a, b) => a - b);
    result.inboundArrival = toRange(inboundIns);
    result.shortestTurnSeenMin = Math.min(...input.turnaroundMin);
    if (input.newOut) {
      result.requiredTurnMin = Math.round((ms(input.newOut)! - quantile(inboundIns, 0.5)) / MIN);
      result.turnTooShort = result.requiredTurnMin < result.shortestTurnSeenMin;
    }
  }

  departures.sort((a, b) => a - b);
  result.departure = toRange(departures);
  if (result.method === 'monte-carlo') result.departureDots = dotQuantiles(departures).map(isoFromMs);

  if (block) {
    const arrivals = new Array<number>(N);
    for (let i = 0; i < N; i++) {
      const dep = departures.length === 1 ? departures[0]! : departures[Math.floor(rand() * departures.length)]!;
      arrivals[i] = dep + draw(block, rand) * MIN;
    }
    arrivals.sort((a, b) => a - b);
    result.arrival = toRange(arrivals);
    const delays = arrivals.map((a) => (a - schedIn) / MIN);
    if (result.method === 'monte-carlo') result.arrivalDelayDots = dotQuantiles(delays).map(Math.round);
    const share = (h: number) => delays.filter((d) => d >= h * 60).length / N;
    result.pArrivalDelayAtLeast = { h2: share(2), h3: share(3), h4: share(4) };
    result.arrivalDelayMin = {
      p10: Math.round(quantile(delays, 0.1)),
      p50: Math.round(quantile(delays, 0.5)),
      p90: Math.round(quantile(delays, 0.9)),
    };
    const medianBlock = quantile([...block.values].sort((a, b) => a - b), 0.5);
    result.departureFor3h = isoFromMs(schedIn + (180 - medianBlock) * MIN);
  }
  return result;
}

export function describeProbability(p: number): string {
  if (p < 0.1) return 'very unlikely';
  if (p < 0.3) return 'unlikely';
  if (p < 0.6) return 'about even';
  if (p < 0.85) return 'likely';
  return 'very likely';
}
