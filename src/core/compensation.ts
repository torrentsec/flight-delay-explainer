import type { CauseResult } from './cause';
import type { AirportInfo, DistanceBand } from './geo';
import { distanceBand, greatCircleKm } from './geo';
import { addMinutes, localDate } from './time';

/** EU member states plus Iceland, Norway and Switzerland, where EU261 also applies. */
export const EU261_COUNTRIES = new Set(
  'AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE IS NO CH'.split(' '),
);
export const UK_COUNTRIES = new Set(['GB']);

/**
 * Operator ICAO code → country of licence, for the main UK and EU/EEA carriers.
 * Unknown codes are treated as non-UK/EU, which only matters for flights arriving in the UK or EU.
 */
const CARRIER_COUNTRY: Record<string, string> = {
  BAW: 'GB', SHT: 'GB', CFE: 'GB', EFW: 'GB', VIR: 'GB', EZY: 'GB', EXS: 'GB', TOM: 'GB', LOG: 'GB', WUK: 'GB', RUK: 'GB',
  DLH: 'DE', EWG: 'DE', CFG: 'DE', TUI: 'DE', CLH: 'DE', AFR: 'FR', TVF: 'FR', KLM: 'NL', TRA: 'NL', TFL: 'NL',
  IBE: 'ES', VLG: 'ES', IBS: 'ES', VOE: 'ES', AEA: 'ES', RYR: 'IE', EIN: 'IE', EJU: 'AT', AUA: 'AT', WZZ: 'HU',
  SAS: 'SE', FIN: 'FI', BEL: 'BE', TAP: 'PT', AEE: 'GR', LOT: 'PL', ITY: 'IT', CSA: 'CZ', ROT: 'RO', BTI: 'LV',
  NAX: 'NO', NSZ: 'SE', ICE: 'IS', SWR: 'CH', EZS: 'CH', EDW: 'CH', LGL: 'LU', CTN: 'HR', ADR: 'SI', AMC: 'MT',
};

export function carrierCountry(operatorIcao: string | undefined): string | undefined {
  return operatorIcao ? CARRIER_COUNTRY[operatorIcao.toUpperCase()] : undefined;
}

type Scheme = 'UK261' | 'EU261';

export interface SchemeResult {
  scheme: Scheme;
  applies: boolean;
  why: string;
  currency: 'GBP' | 'EUR';
  /** Compensation for an arrival delay of 3 hours or more (4 hours or more for >3,500 km). */
  amount?: number;
  /** The halved amount for >3,500 km flights arriving 3–4 hours late. */
  reducedAmount?: number;
}

const AMOUNTS: Record<Scheme, Record<DistanceBand, number>> = {
  UK261: { short: 220, medium: 350, long: 520 },
  EU261: { short: 250, medium: 400, long: 600 },
};

/** Departure delay at which meals and drinks become due, by distance. */
const CARE_THRESHOLD_MIN: Record<DistanceBand, number> = { short: 120, medium: 180, long: 240 };

export function schemesFor(origin: AirportInfo, destination: AirportInfo, operatorIcao?: string): SchemeResult[] {
  const carrier = carrierCountry(operatorIcao);
  const ukCarrier = carrier !== undefined && UK_COUNTRIES.has(carrier);
  const euCarrier = carrier !== undefined && EU261_COUNTRIES.has(carrier);
  const fromUk = UK_COUNTRIES.has(origin.country);
  const toUk = UK_COUNTRIES.has(destination.country);
  const fromEu = EU261_COUNTRIES.has(origin.country);
  const toEu = EU261_COUNTRIES.has(destination.country);
  const carrierName = carrier ? `${operatorIcao} (${carrier})` : operatorIcao ? `${operatorIcao}` : 'the airline';

  const uk: SchemeResult = { scheme: 'UK261', applies: false, currency: 'GBP', why: '' };
  if (fromUk) {
    uk.applies = true;
    uk.why = `It departs from the UK (${origin.iata}), so UK261 applies whatever the airline.`;
  } else if (toUk && (ukCarrier || euCarrier)) {
    uk.applies = true;
    uk.why = `It arrives in the UK on a UK or EU airline (${carrierName}).${fromEu ? ' If you already received EU261 care or compensation for this flight, you cannot claim twice.' : ''}`;
  } else if (toUk) {
    uk.why = `It arrives in the UK, but ${carrierName} isn't a UK or EU airline${carrier ? '' : ' that we recognise'}.`;
  } else {
    uk.why = 'It neither departs from nor arrives in the UK.';
  }

  const eu: SchemeResult = { scheme: 'EU261', applies: false, currency: 'EUR', why: '' };
  if (fromEu) {
    eu.applies = true;
    eu.why = `It departs from ${origin.country}, where EU261 applies whatever the airline.`;
  } else if (toEu && euCarrier) {
    eu.applies = true;
    eu.why = `It arrives in ${destination.country} on an EU/EEA airline (${carrierName}).`;
  } else if (toEu) {
    eu.why = `It arrives in the EU, but ${carrierName} isn't an EU/EEA airline${carrier ? '' : ' that we recognise'}.`;
  } else {
    eu.why = 'It neither departs from nor arrives in the EU, Iceland, Norway or Switzerland.';
  }
  return [uk, eu];
}

/** The band used for amounts: intra-EU (or intra-UK) flights over 1,500 km pay the middle rate. */
export function amountBand(scheme: Scheme, km: number, origin: AirportInfo, destination: AirportInfo): DistanceBand {
  const band = distanceBand(km);
  const zone = scheme === 'EU261' ? EU261_COUNTRIES : UK_COUNTRIES;
  if (band === 'long' && zone.has(origin.country) && zone.has(destination.country)) return 'medium';
  return band;
}

export interface CompensationInput {
  origin: AirportInfo;
  destination: AirportInfo;
  operatorIcao?: string;
  scheduledOut: string;
  scheduledIn: string;
  /** Median expected gate departure. */
  expectedOut?: string;
  pArrival3h?: number;
  pArrival4h?: number;
  cause: CauseResult;
}

export interface CompensationResult {
  distanceKm: number;
  band: DistanceBand;
  schemes: SchemeResult[];
  pArrival3h?: number;
  pArrival4h?: number;
  verdict: string;
  care: { thresholdMin: number; dueFrom: string; likely: boolean; text: string };
  hotel?: string;
  extraordinary: string;
  disclaimer: string;
}

export const chanceText = (p: number) => (p < 0.01 ? 'under 1% chance' : p > 0.99 ? 'over 99% chance' : `about a ${Math.round(p * 100)}% chance`);

const money = (amount: number, currency: 'GBP' | 'EUR') => (currency === 'GBP' ? `£${amount}` : `€${amount}`);

export function assessCompensation(input: CompensationInput): CompensationResult {
  const km = greatCircleKm(input.origin, input.destination);
  const band = distanceBand(km);
  const schemes = schemesFor(input.origin, input.destination, input.operatorIcao).map((s) => {
    if (!s.applies) return s;
    const b = amountBand(s.scheme, km, input.origin, input.destination);
    const amount = AMOUNTS[s.scheme][b];
    return { ...s, amount, reducedAmount: b === 'long' ? amount / 2 : undefined };
  });
  const applicable = schemes.filter((s) => s.applies);

  // Care follows the same distance rule as the amounts.
  const careBand = applicable[0] ? amountBand(applicable[0].scheme, km, input.origin, input.destination) : band;
  const thresholdMin = CARE_THRESHOLD_MIN[careBand];
  const dueFrom = addMinutes(input.scheduledOut, thresholdMin);
  const expectedDelay =
    input.expectedOut !== undefined ? (Date.parse(input.expectedOut) - Date.parse(input.scheduledOut)) / 60000 : undefined;
  const careLikely = expectedDelay !== undefined && expectedDelay >= thresholdMin;

  let hotel: string | undefined;
  const tz = input.origin.timezone;
  if (input.expectedOut && localDate(input.expectedOut, tz) !== localDate(input.scheduledOut, tz)) {
    hotel = 'The new departure falls on the next calendar day. If you need to stay overnight, the airline must provide a hotel and transport to it.';
  } else {
    hotel = 'If the delay runs overnight, the airline must also provide a hotel and transport to it.';
  }

  const p3 = input.pArrival3h;
  let verdict: string;
  if (applicable.length === 0) {
    verdict = 'Neither UK261 nor EU261 covers this flight, so there is no statutory compensation for the delay.';
  } else if (p3 === undefined) {
    verdict = 'We could not estimate the arrival delay, so we cannot say whether it will reach the 3-hour threshold.';
  } else {
    const s = applicable[0]!;
    const amounts =
      s.reducedAmount
        ? `${money(s.reducedAmount, s.currency)} if it arrives 3–4 hours late, ${money(s.amount!, s.currency)} at 4 hours or more`
        : `${money(s.amount!, s.currency)}`;
    const chance = p3 < 0.1 ? 'Probably not' : p3 < 0.4 ? 'Unlikely' : p3 < 0.7 ? 'Possibly' : 'Probably';
    verdict = `${chance}: ${chanceText(p3)} the arrival delay reaches 3 hours. Under ${s.scheme} that would be ${amounts}.`;
  }

  const extra = input.cause.extraordinary;
  const extraordinary =
    extra === 'likely'
      ? 'The likely cause (weather, air traffic control or an airport-wide problem) usually counts as "extraordinary circumstances", which would remove the right to compensation. Care (meals, hotel) is still owed.'
      : extra === 'unlikely'
        ? 'The likely cause looks aircraft- or airline-specific. Technical faults and crew problems usually do not count as "extraordinary circumstances", so compensation would normally be owed if the delay is long enough. Ask the airline for the stated reason.'
        : 'We could not tell whether "extraordinary circumstances" (weather, air traffic control, security) were involved. If they were, they remove the right to compensation but not to care.';

  return {
    distanceKm: Math.round(km),
    band,
    schemes,
    pArrival3h: p3,
    pArrival4h: input.pArrival4h,
    verdict,
    care: {
      thresholdMin,
      dueFrom,
      likely: careLikely,
      text: `Meals and drinks are due once departure is ${thresholdMin / 60} hours late.`,
    },
    hotel,
    extraordinary,
    disclaimer: 'This is an estimate from public flight data, not legal advice. The arrival delay that counts is when the doors open at the gate.',
  };
}
