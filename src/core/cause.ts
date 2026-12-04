import type { ChainResult, LegAnalysis } from './chain';
import { LATE_THRESHOLD_MIN } from './chain';
import type { Confidence, Metar } from './types';
import { formatDuration } from './time';

export type CauseKind = 'knock-on' | 'aircraft' | 'airport' | 'weather' | 'unknown' | 'none';

/** How the other departures from an airport did in the same window. */
export interface AirportStats {
  airport: string;
  windowStart: string;
  windowEnd: string;
  total: number;
  late: number;
  medianDelayMin?: number;
}

export interface CauseFinding {
  kind: Exclude<CauseKind, 'knock-on'>;
  confidence: Confidence;
  airport?: string;
  reason: string;
  /** Weather features seen around the time, if any. */
  weather?: string[];
}

export interface CauseResult {
  kind: CauseKind;
  confidence: Confidence;
  headline: string;
  reason: string;
  /** For a knock-on delay, what most likely started it on the earlier leg. */
  origin?: CauseFinding & { legIndex: number; ident: string };
  /** Whether the cause would usually count as "extraordinary circumstances". */
  extraordinary: 'likely' | 'unlikely' | 'unclear';
}

const MIN_SAMPLE = 8;

/** Weather features that typically slow or stop operations. */
export function severeWeather(metars: Metar[]): string[] {
  const found = new Set<string>();
  for (const m of metars) {
    const wx = ` ${m.weather ?? ''} `;
    if (/TS/.test(wx)) found.add('thunderstorms');
    if (/(SN|SG|PL|GS|GR)/.test(wx)) found.add('snow or ice pellets');
    if (/FZ/.test(wx)) found.add('freezing precipitation or fog');
    if (/(FG)/.test(wx) || (m.visibilityM !== undefined && m.visibilityM < 800)) found.add('fog or very low visibility');
    if ((m.gustKt ?? 0) >= 35 || (m.windKt ?? 0) >= 30) found.add('strong wind');
    if (m.ceilingFt !== undefined && m.ceilingFt < 200) found.add('very low cloud');
  }
  return [...found];
}

const pct = (x: number) => `${Math.round(x * 100)}%`;

/**
 * Classifies why a leg left late when the inbound aircraft doesn't explain it.
 * Looks at the rest of the airport's departures and the weather.
 */
export function classifyOrigin(
  a: LegAnalysis,
  stats: AirportStats | undefined,
  metars: Metar[],
  kind: 'departure' | 'enroute' = 'departure',
): CauseFinding {
  const airport = kind === 'enroute' ? code(a.leg.destination) : code(a.leg.origin);
  const wx = severeWeather(metars);
  const wxText = wx.length ? `Weather reports at ${airport} show ${wx.join(', ')}.` : '';

  if (kind === 'enroute') {
    if (wx.length) {
      return {
        kind: 'weather',
        confidence: 'medium',
        airport,
        weather: wx,
        reason: `The flight took ${formatDuration(a.enrouteGainMin ?? 0)} longer than planned to reach the gate. ${wxText} That points to arrival delays caused by weather.`,
      };
    }
    return {
      kind: 'airport',
      confidence: 'low',
      airport,
      reason: `The flight took ${formatDuration(a.enrouteGainMin ?? 0)} longer than planned to reach the gate, which suggests holding, air traffic flow restrictions or a long wait for a stand at ${airport}.`,
    };
  }

  const lateBy = formatDuration(a.originDelayMin ?? a.departureDelayMin ?? 0);
  const inboundNote =
    a.propagatedMin === undefined
      ? `We couldn't see the inbound flight, so it may have arrived late.`
      : a.propagatedMin === 0
        ? `The inbound aircraft arrived in time for a normal turnaround.`
        : `The late inbound explains only ${formatDuration(a.propagatedMin)} of it.`;

  if (!stats || stats.total < MIN_SAMPLE) {
    if (wx.length) {
      return {
        kind: 'weather',
        confidence: 'low',
        airport,
        weather: wx,
        reason: `It left ${lateBy} late. ${inboundNote} ${wxText} There wasn't enough data on other departures to check whether they were affected too.`,
      };
    }
    return {
      kind: a.propagatedMin === undefined ? 'unknown' : 'aircraft',
      confidence: 'low',
      airport,
      reason: `It left ${lateBy} late. ${inboundNote} There wasn't enough data on other departures from ${airport} to compare.`,
    };
  }

  const share = stats.late / stats.total;
  const others = `${stats.late} of ${stats.total} other departures from ${airport} in the same window (${pct(share)}) left more than ${LATE_THRESHOLD_MIN} minutes late.`;

  if (share >= 0.4) {
    if (wx.length) {
      return {
        kind: 'weather',
        confidence: share >= 0.5 ? 'high' : 'medium',
        airport,
        weather: wx,
        reason: `${others} ${wxText} Most likely weather.`,
      };
    }
    return {
      kind: 'airport',
      confidence: share >= 0.6 && stats.total >= 15 ? 'high' : 'medium',
      airport,
      reason: `${others} With no severe weather reported, that points to an airport-wide problem or air traffic control restrictions.`,
    };
  }
  if (share >= 0.25 && wx.length) {
    return {
      kind: 'weather',
      confidence: 'medium',
      airport,
      weather: wx,
      reason: `${others} ${wxText} Weather may have played a part.`,
    };
  }
  return {
    kind: a.propagatedMin === undefined ? 'unknown' : 'aircraft',
    confidence: a.propagatedMin === undefined ? 'low' : wx.length ? 'low' : 'medium',
    airport,
    weather: wx.length ? wx : undefined,
    reason: `It left ${lateBy} late. ${inboundNote} ${others} The rest of the airport ran normally, so the data suggests a problem specific to this aircraft or airline: likely technical, crew or ground handling.${wx.length ? ` (${wxText})` : ''}`,
  };
}

function code(ref: { iata?: string; icao?: string }): string {
  return ref.iata ?? ref.icao ?? '?';
}

const KIND_TEXT: Record<CauseFinding['kind'], string> = {
  aircraft: 'an aircraft- or airline-specific problem',
  airport: 'airport-wide or air traffic control delays',
  weather: 'weather',
  unknown: 'an unknown cause',
  none: 'nothing',
};

export function extraordinaryFor(kind: CauseFinding['kind']): CauseResult['extraordinary'] {
  if (kind === 'weather' || kind === 'airport') return 'likely';
  if (kind === 'aircraft') return 'unlikely';
  return 'unclear';
}

/**
 * Turns the chain analysis into a cause. `findingFor` classifies the leg where lateness first appears.
 * Every result is worded as an inference: airlines rarely publish the real reason.
 */
export function classifyCause(chain: ChainResult, findingFor: (index: number) => CauseFinding): CauseResult {
  const target = chain.legs[chain.legs.length - 1];
  if (!target || target.departureDelayMin === undefined) {
    return {
      kind: 'unknown',
      confidence: 'low',
      headline: 'Not enough data to work out a cause',
      reason: 'There are no departure times for this flight yet, so we cannot tell how late it is or why.',
      extraordinary: 'unclear',
    };
  }
  const targetLate = target.departureDelayMin >= LATE_THRESHOLD_MIN;
  if (!targetLate && chain.sourceIndex === -1) {
    return {
      kind: 'none',
      confidence: target.outQuality === 'actual' ? 'high' : 'medium',
      headline: 'This flight is running roughly on time',
      reason: `The departure is ${formatDuration(target.departureDelayMin)} from schedule.`,
      extraordinary: 'unclear',
    };
  }
  if (chain.sourceIndex === -1) {
    return {
      kind: 'unknown',
      confidence: 'low',
      headline: 'The data does not show where the delay started',
      reason: 'The flight is late but no leg shows lateness the previous one does not explain. Times may be missing or estimated.',
      extraordinary: 'unclear',
    };
  }

  const src = chain.legs[chain.sourceIndex]!;
  const finding = findingFor(chain.sourceIndex);
  const isTarget = chain.sourceIndex === chain.legs.length - 1;
  // If the earliest leg we saw is the source, the real start may be further back.
  const blind = chain.sourceIndex === 0 && chain.legs.length > 1 && chain.truncated;
  const confidence: Confidence = blind && finding.confidence === 'high' ? 'medium' : finding.confidence;

  if (isTarget) {
    return {
      kind: finding.kind,
      confidence,
      headline: `Most likely ${KIND_TEXT[finding.kind]} at ${finding.airport}`,
      reason: finding.reason,
      extraordinary: extraordinaryFor(finding.kind),
    };
  }

  const via = chain.legs
    .slice(chain.sourceIndex + 1)
    .map((l) => l.leg.identIata ?? l.leg.ident)
    .join(' → ');
  const estimated = chain.legs.slice(chain.sourceIndex).some((l) => l.outQuality !== 'actual' || l.inQuality !== 'actual');
  const srcName = src.leg.identIata ?? src.leg.ident;
  return {
    kind: 'knock-on',
    confidence: estimated ? 'medium' : 'high',
    headline: `Most likely a knock-on delay: the aircraft was already late from ${srcName}, which looks like ${KIND_TEXT[finding.kind]} at ${finding.airport}`,
    reason: `The delay started on an earlier flight by the same aircraft (${srcName}) and carried through to ${via}. ${finding.reason}`,
    origin: { ...finding, confidence, legIndex: chain.sourceIndex, ident: srcName },
    extraordinary: extraordinaryFor(finding.kind),
  };
}
