import type { Providers, SourceCall } from '../providers/interfaces';
import { QuotaError } from '../providers/interfaces';
import type { AirportStats, CauseResult } from './cause';
import { classifyCause, classifyOrigin } from './cause';
import type { LegAnalysis } from './chain';
import { LATE_THRESHOLD_MIN, analyseChain, bestIn, bestOut } from './chain';
import type { CompensationResult } from './compensation';
import { assessCompensation } from './compensation';
import type { ForecastResult } from './forecast';
import { describeProbability, forecastDeparture } from './forecast';
import type { AirportInfo } from './geo';
import { findAirport } from './geo';
import type { AirportRef, FlightLeg, LivePosition, Metar } from './types';
import { addMinutes, formatDuration, localToUtc, minutesBetween, ms } from './time';

export interface ExplainQuery {
  flight: string;
  /** Local departure date, YYYY-MM-DD. */
  date: string;
  /** The airline's new departure time as local HH:MM, if you know better than the data. */
  newTime?: string;
}

export interface ExplainOptions {
  now?: number;
  /** How far back to look for turnaround and block-time history. */
  historyDays?: number;
  maxLegs?: number;
  maxHours?: number;
}

export interface TimelineRow {
  ident: string;
  from: string;
  to: string;
  fromTz: string;
  toTz: string;
  registration?: string;
  scheduledOut?: string;
  out?: string;
  outQuality: LegAnalysis['outQuality'];
  scheduledIn?: string;
  in?: string;
  inQuality: LegAnalysis['inQuality'];
  departureDelayMin?: number;
  arrivalDelayMin?: number;
  groundMin?: number;
  plannedGroundMin?: number;
  /** Where the times came from, if not the main flight data provider. */
  timesFrom?: string;
  isSource: boolean;
  isTarget: boolean;
}

export interface Report {
  query: ExplainQuery;
  found: boolean;
  generatedAt: string;
  flight?: {
    ident: string;
    identIata?: string;
    origin: string;
    destination: string;
    originTz: string;
    destinationTz: string;
    registration?: string;
    aircraftType?: string;
    scheduledOut?: string;
    newOut?: string;
    newOutFrom?: 'you' | 'airline';
    scheduledIn?: string;
    status?: string;
    cancelled?: boolean;
  };
  headline: string[];
  timeline: TimelineRow[];
  cause?: CauseResult;
  departure?: ForecastResult & { history: { turnarounds: number; inboundTrips: number; blocks: number } };
  compensation?: CompensationResult;
  aircraft?: LivePosition;
  gaps: string[];
  warnings: string[];
  sources: SourceCall[];
}

const H = 3600_000;
const label = (a: AirportRef) => a.iata ?? a.icao ?? '?';
const apiCode = (a: AirportRef) => a.icao ?? a.iata ?? '';

export function formatLocal(iso: string | undefined, tz: string): string {
  if (!iso) return '—';
  return new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(
    new Date(iso),
  );
}

/** Pacific and much of Asia have patchy ground-station coverage for crowd-sourced ADS-B. */
function thinCoverage(...airports: (AirportInfo | undefined)[]): boolean {
  return airports.some((a) => a && (a.lon >= 100 || a.lon <= -150));
}

function hashSeed(s: string): number {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}

async function attempt<T>(gaps: string[], what: string, fn: () => Promise<T>): Promise<T | undefined> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof QuotaError) {
      gaps.push(`${err.source} quota or rate limit reached while fetching ${what}; showing cached or partial data.`);
    } else {
      gaps.push(`Couldn't fetch ${what}: ${err instanceof Error ? err.message : String(err)}.`);
    }
    return undefined;
  }
}

/** Pairs each departure of the outbound flight with the latest arrival of the inbound flight before it. */
export function turnarounds(outbound: FlightLeg[], inbound: FlightLeg[]): number[] {
  const result: number[] = [];
  for (const o of outbound) {
    const out = o.actualOut;
    if (!out) continue;
    let best: { inT: number } | undefined;
    for (const i of inbound) {
      const b = bestIn(i);
      if (b.q !== 'actual' || !b.t) continue;
      if (apiCode(i.destination) !== apiCode(o.origin) && label(i.destination) !== label(o.origin)) continue;
      if (o.registration && i.registration && o.registration !== i.registration) continue;
      const inT = ms(b.t)!;
      const gap = ms(out)! - inT;
      if (gap <= 0 || gap > 8 * H) continue;
      if (!best || inT > best.inT) best = { inT };
    }
    if (best) result.push(Math.round((ms(out)! - best.inT) / 60000));
  }
  return result;
}

export function gateToGate(legs: FlightLeg[]): number[] {
  return legs
    .map((l) => (l.actualOut && bestIn(l).q === 'actual' ? minutesBetween(l.actualOut, bestIn(l).t) : undefined))
    .filter((x): x is number => x !== undefined && x > 0);
}

export async function explain(query: ExplainQuery, p: Providers, opts: ExplainOptions = {}): Promise<Report> {
  const now = opts.now ?? Date.now();
  const historyDays = opts.historyDays ?? 14;
  const maxLegs = opts.maxLegs ?? 3;
  const maxHours = opts.maxHours ?? 36;
  const gaps: string[] = [];
  const ident = query.flight.toUpperCase().replace(/\s+/g, '');
  const report: Report = {
    query: { ...query, flight: ident },
    found: false,
    generatedAt: new Date(now).toISOString(),
    headline: [],
    timeline: [],
    gaps,
    warnings: [],
    sources: [],
  };

  // 1. The flight itself.
  const candidates = (await attempt(gaps, `flight ${ident}`, () => p.flights.flightsByIdent(ident, query.date))) ?? [];
  const target =
    candidates.filter((f) => !f.cancelled).sort((a, b) => (a.scheduledOut ?? '').localeCompare(b.scheduledOut ?? ''))[0] ??
    candidates[0];
  if (!target) {
    report.headline = [`We couldn't find ${ident} departing on ${query.date}.`];
    if (!gaps.length) gaps.push('The flight data provider returned no matching flight. Check the flight number and the local departure date.');
    return report;
  }
  report.found = true;

  const originInfo =
    findAirport(target.origin) ?? (await attempt(gaps, `airport ${label(target.origin)}`, async () => p.flights.airport?.(apiCode(target.origin))));
  const destInfo =
    findAirport(target.destination) ??
    (await attempt(gaps, `airport ${label(target.destination)}`, async () => p.flights.airport?.(apiCode(target.destination))));
  const originTz = target.origin.timezone ?? originInfo?.timezone ?? 'UTC';
  const destTz = target.destination.timezone ?? destInfo?.timezone ?? 'UTC';

  // The airline's new time: what you typed wins over what the data says.
  let newOut: string | undefined;
  let newOutFrom: 'you' | 'airline' | undefined;
  if (query.newTime && /^\d{2}:\d{2}$/.test(query.newTime) && target.scheduledOut) {
    newOut = localToUtc(query.date, query.newTime, originTz);
    // "00:30" for a 23:00 flight means the next day.
    if (ms(newOut)! < ms(target.scheduledOut)! - 6 * H) newOut = addMinutes(newOut, 24 * 60);
    newOutFrom = 'you';
  } else if (target.estimatedOut && target.scheduledOut && Math.abs(minutesBetween(target.scheduledOut, target.estimatedOut)!) >= 5) {
    newOut = target.estimatedOut;
    newOutFrom = 'airline';
  }

  // Analyse the chain against the new time when you supplied it.
  if (newOutFrom === 'you' && !target.actualOut) target.estimatedOut = newOut;

  report.flight = {
    ident: target.ident,
    identIata: target.identIata,
    origin: label(target.origin),
    destination: label(target.destination),
    originTz,
    destinationTz: destTz,
    registration: target.registration,
    aircraftType: target.aircraftType,
    scheduledOut: target.scheduledOut,
    newOut,
    newOutFrom,
    scheduledIn: target.scheduledIn,
    status: target.status,
    cancelled: target.cancelled,
  };

  // 2. Walk back through the aircraft's previous flights.
  const chain: FlightLeg[] = [target];
  let truncated = false;
  const cutoff = (ms(target.scheduledOut) ?? now) - maxHours * H;
  // One query for everything the aircraft flew in the window usually finds every earlier leg,
  // instead of one lookup per leg.
  let byReg: FlightLeg[] | undefined;
  if (target.registration && target.scheduledOut && p.flights.flightsByRegistration) {
    byReg =
      (await attempt(gaps, `flights by ${target.registration}`, () =>
        p.flights.flightsByRegistration!(target.registration!, new Date(cutoff - 12 * H).toISOString(), target.scheduledOut!),
      )) ?? [];
  }
  while (chain.length < 1 + maxLegs) {
    const cur = chain[0]!;
    let prev: FlightLeg | undefined;
    if (cur.inboundId) {
      prev =
        byReg?.find((f) => f.id === cur.inboundId) ??
        (await attempt(gaps, `the flight before ${cur.ident}`, () => p.flights.flightById(cur.inboundId!)));
    } else if (cur.registration && byReg) {
      prev = byReg
        .filter((f) => label(f.destination) === label(cur.origin) && (f.scheduledIn ?? '') <= (cur.scheduledOut ?? ''))
        .sort((a, b) => (b.scheduledIn ?? '').localeCompare(a.scheduledIn ?? ''))[0];
    }
    if (!prev) {
      truncated = true;
      gaps.push(`No data on the flight before ${cur.identIata ?? cur.ident} (${label(cur.origin)}), so the walk back stops there.`);
      break;
    }
    if ((ms(prev.scheduledOut) ?? 0) < cutoff) break;
    chain.unshift(prev);
  }

  // 3. Live position and ADS-B cross-check.
  const reg = target.registration;
  for (const t of p.tracks) {
    if (!t.livePosition || report.aircraft || !reg) continue;
    report.aircraft = await attempt(gaps, `the live position of ${reg}`, () => t.livePosition!({ registration: reg }));
  }
  if (reg && !report.aircraft && p.tracks.some((t) => t.livePosition)) {
    const legAirports = chain.flatMap((l) => [findAirport(l.origin), findAirport(l.destination)]);
    gaps.push(
      thinCoverage(...legAirports)
        ? `No live ADS-B position for ${reg}. Crowd-sourced ADS-B coverage is thin over the Pacific and parts of Asia, so it may simply be out of range.`
        : `No live ADS-B position for ${reg} right now; it may be parked with its transponder off.`,
    );
  }
  const icao24 = report.aircraft?.hex;
  const timesFrom = new Map<string, string>();
  for (const t of p.tracks) {
    if (!t.flightsByAircraft || !icao24) continue;
    for (const leg of chain.slice(0, -1)) {
      if (leg.actualOut || leg.actualOff || !leg.scheduledOut || !leg.scheduledIn) continue;
      if (ms(leg.scheduledIn)! > Math.floor(now / (24 * H)) * 24 * H) continue; // not in the nightly batch yet
      const seen = await attempt(gaps, `ADS-B history for ${leg.ident}`, () =>
        t.flightsByAircraft!(icao24, addMinutes(leg.scheduledOut!, -180), addMinutes(leg.scheduledIn!, 240)),
      );
      const match = seen?.find((s) => !s.departureIcao || s.departureIcao === leg.origin.icao);
      if (match) {
        leg.actualOff = match.firstSeen;
        leg.actualOn = match.lastSeen;
        timesFrom.set(leg.id, t.name);
      } else if (seen) {
        const a = [findAirport(leg.origin), findAirport(leg.destination)];
        gaps.push(
          `${t.name} has no track for ${leg.ident} (${label(leg.origin)}→${label(leg.destination)})${thinCoverage(...a) ? ': ADS-B coverage there is thin' : ''}.`,
        );
      }
    }
  }

  // 4. Recent history for turnarounds and block times.
  const inbound = chain.length > 1 ? chain[chain.length - 2]! : undefined;
  const before = target.scheduledOut ?? new Date(now).toISOString();
  const targetHist =
    (await attempt(gaps, `recent ${ident} history`, () => p.flights.recentFlights(target.ident, historyDays, before)))?.filter(
      (f) => f.id !== target.id,
    ) ?? [];
  const inboundHist = inbound
    ? ((await attempt(gaps, `recent ${inbound.ident} history`, () => p.flights.recentFlights(inbound.ident, historyDays, before)))?.filter(
        (f) => f.id !== inbound.id,
      ) ?? [])
    : [];
  const turns = inbound ? turnarounds(targetHist, inboundHist) : [];
  const inboundTrips = gateToGate(inboundHist);
  const blocks = gateToGate(targetHist);
  if (inbound && turns.length < 3) {
    gaps.push(`Only ${turns.length} recent turnarounds from ${inbound.ident} to ${target.ident} were found, so the departure range is rough.`);
  }

  // 5. Where did the lateness start?
  const lastIndex = chain.length - 1;
  const analysis = analyseChain(chain, (i) => (i === lastIndex && turns.length ? Math.min(...turns) : undefined), truncated);
  let stats: AirportStats | undefined;
  let metars: Metar[] = [];
  if (analysis.sourceIndex >= 0) {
    const src = analysis.legs[analysis.sourceIndex]!;
    const leg = src.leg;
    if (analysis.sourceKind === 'departure' && leg.scheduledOut) {
      const start = addMinutes(leg.scheduledOut, -90);
      const end = addMinutes(leg.scheduledOut, 90);
      const deps = await attempt(gaps, `other departures from ${label(leg.origin)}`, () =>
        p.flights.airportDepartures(apiCode(leg.origin), start, end),
      );
      if (deps) {
        const delays = deps
          .filter((d) => d.ident !== leg.ident && d.id !== leg.id && !d.cancelled && d.scheduledOut)
          .map((d) => minutesBetween(d.scheduledOut, bestOut(d).t))
          .filter((x): x is number => x !== undefined);
        const sorted = [...delays].sort((a, b) => a - b);
        stats = {
          airport: label(leg.origin),
          windowStart: start,
          windowEnd: end,
          total: delays.length,
          late: delays.filter((d) => d >= LATE_THRESHOLD_MIN).length,
          medianDelayMin: sorted.length ? sorted[Math.floor(sorted.length / 2)] : undefined,
        };
      }
    }
    const at = analysis.sourceKind === 'enroute' ? leg.destination : leg.origin;
    const from = analysis.sourceKind === 'enroute' ? leg.scheduledIn : leg.scheduledOut;
    const to = analysis.sourceKind === 'enroute' ? src.in : src.out;
    if (p.weather && at.icao && from) {
      metars =
        (await attempt(gaps, `weather at ${label(at)}`, () =>
          p.weather!.metars(at.icao!, addMinutes(from, -120), to ?? addMinutes(from, 180)),
        )) ?? [];
      if (!metars.length) gaps.push(`No weather reports found for ${label(at)} around that time.`);
    }
  }
  report.cause = classifyCause(analysis, (i) =>
    classifyOrigin(analysis.legs[i]!, stats, metars, analysis.sourceKind ?? 'departure'),
  );

  report.timeline = analysis.legs.map((a, i) => ({
    ident: a.leg.identIata ?? a.leg.ident,
    from: label(a.leg.origin),
    to: label(a.leg.destination),
    fromTz: a.leg.origin.timezone ?? findAirport(a.leg.origin)?.timezone ?? 'UTC',
    toTz: a.leg.destination.timezone ?? findAirport(a.leg.destination)?.timezone ?? 'UTC',
    registration: a.leg.registration,
    scheduledOut: a.leg.scheduledOut,
    out: a.out,
    outQuality: a.outQuality,
    scheduledIn: a.leg.scheduledIn,
    in: a.in,
    inQuality: a.inQuality,
    departureDelayMin: a.departureDelayMin,
    arrivalDelayMin: a.arrivalDelayMin,
    groundMin: a.groundMin,
    plannedGroundMin: a.plannedGroundMin,
    timesFrom: timesFrom.get(a.leg.id),
    isSource: i === analysis.sourceIndex,
    isTarget: i === lastIndex,
  }));

  // 6. How believable is the new time?
  if (target.scheduledOut && target.scheduledIn && !target.cancelled) {
    const ib = inbound ? bestIn(inbound) : undefined;
    const forecast = forecastDeparture({
      scheduledOut: target.scheduledOut,
      scheduledIn: target.scheduledIn,
      newOut,
      actualOut: target.actualOut,
      inbound: inbound
        ? {
            actualOut: inbound.actualOut,
            estimatedOut: inbound.actualOut ? undefined : bestOut(inbound).t,
            actualIn: ib?.q === 'actual' ? ib.t : undefined,
            estimatedIn: inbound.estimatedIn,
            gateToGateMin: inboundTrips,
          }
        : undefined,
      turnaroundMin: turns,
      blockMin: blocks,
      scheduledBlockMin: minutesBetween(target.scheduledOut, target.scheduledIn),
      seed: hashSeed(`${ident}${query.date}`),
    });
    report.departure = { ...forecast, history: { turnarounds: turns.length, inboundTrips: inboundTrips.length, blocks: blocks.length } };
  }

  // 7. Compensation.
  if (originInfo && destInfo && target.scheduledOut && target.scheduledIn && report.cause) {
    report.compensation = assessCompensation({
      origin: originInfo,
      destination: destInfo,
      operatorIcao: target.operatorIcao ?? target.ident.slice(0, 3),
      scheduledOut: target.scheduledOut,
      scheduledIn: target.scheduledIn,
      expectedOut: report.departure?.departure?.p50 ?? newOut,
      pArrival3h: report.departure?.pArrivalDelayAtLeast.h3,
      pArrival4h: report.departure?.pArrivalDelayAtLeast.h4,
      cause: report.cause,
    });
  } else {
    gaps.push(`We don't have coordinates for ${!originInfo ? label(target.origin) : label(target.destination)}, so we can't work out the distance band for compensation.`);
  }

  report.headline = headline(report, originTz);
  return report;
}

function headline(r: Report, tz: string): string[] {
  const f = r.flight!;
  const lines: string[] = [];
  const name = f.identIata ?? f.ident;
  if (f.cancelled) return [`${name} is shown as cancelled. Delay compensation doesn't apply, but cancellation rules may.`];
  const d = r.departure;
  const delay = minutesBetween(f.scheduledOut, d?.method === 'departed' ? d.departure?.p50 : (f.newOut ?? d?.departure?.p50));
  if (d?.method === 'departed') {
    lines.push(`${name} left the gate at ${formatLocal(d.departure?.p50, tz)}, ${formatDuration(delay ?? 0)} after schedule.`);
  } else if (delay !== undefined && delay >= LATE_THRESHOLD_MIN) {
    lines.push(`${name} is delayed by about ${formatDuration(delay)}${f.newOut ? ` (new departure ${formatLocal(f.newOut, tz)})` : ''}.`);
  } else {
    lines.push(`${name} is not showing a significant delay.`);
  }
  if (r.cause && r.cause.kind !== 'none') lines.push(r.cause.headline + '.');
  if (d?.departure && d.method === 'monte-carlo') {
    const range = `${formatLocal(d.departure.p10, tz)}–${formatLocal(d.departure.p90, tz)}`;
    if (f.newOut && d.pDepartByNewTime !== undefined) {
      lines.push(
        `Leaving by ${formatLocal(f.newOut, tz)} is ${describeProbability(d.pDepartByNewTime)} (${Math.round(d.pDepartByNewTime * 100)}%). Expect about ${formatLocal(d.departure.p50, tz)}, likely ${range}.`,
      );
    } else {
      lines.push(`Expect departure about ${formatLocal(d.departure.p50, tz)}, likely ${range}.`);
    }
  }
  const c = r.compensation;
  if (c) {
    const scheme = c.schemes.find((s) => s.applies)?.scheme;
    let line = c.verdict.split('. Under')[0]! + '.';
    if (scheme && d?.departureFor3h && d.method === 'monte-carlo' && (c.pArrival3h ?? 1) < 0.5) {
      line += ` ${scheme} compensation is unlikely unless departure slips past about ${formatLocal(d.departureFor3h, tz)}.`;
    }
    lines.push(line);
  }
  return lines;
}
