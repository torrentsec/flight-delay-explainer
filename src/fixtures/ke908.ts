import type { FlightLeg, Metar } from '../core/types';
import { addMinutes } from '../core/time';
import type { FixtureData } from '../providers/fixture';

// A real case: Korean Air KE908 London Heathrow → Seoul Incheon on 4 December 2026, flown by HL8347 (B77W).
// The three legs on the day use the reported times. All times are UTC:
//   KE418 GUM→ICN  sched 02:40 ChST (16:40Z on the 3rd), left 02:57; sched arr 06:30 KST, landed 06:12.
//   KE907 ICN→LHR  sched 10:40 KST (01:40Z), gate departure 13:29 KST (04:29Z); sched arr 16:30 GMT, est. 19:20.
//   KE908 LHR→ICN  sched 18:50 GMT, rescheduled to 21:00 GMT; sched arr 16:25 KST (07:25Z on the 5th), est. 18:35 KST.
// The history is synthetic but matches what was observed over the previous ~12 days:
// KE907→KE908 turnarounds of about 1h48m–2h42m (typically ~2h) and KE908 gate-to-gate times of 11h43m–12h16m.

export const KE908_NOW = '2026-12-04T15:00:00Z';

const GUM = { iata: 'GUM', icao: 'PGUM', timezone: 'Pacific/Guam' };
const ICN = { iata: 'ICN', icao: 'RKSI', timezone: 'Asia/Seoul' };
const LHR = { iata: 'LHR', icao: 'EGLL', timezone: 'Europe/London' };
const KAL = { operatorIcao: 'KAL', operatorIata: 'KE' };

const KE418: FlightLeg = {
  id: 'KAL418-20261203',
  ident: 'KAL418',
  identIata: 'KE418',
  ...KAL,
  origin: GUM,
  destination: ICN,
  registration: 'HL8347',
  aircraftType: 'B77W',
  status: 'Arrived',
  scheduledOut: '2026-12-03T16:40:00Z',
  actualOut: '2026-12-03T16:57:00Z',
  scheduledIn: '2026-12-03T21:30:00Z',
  actualOn: '2026-12-03T21:12:00Z',
};

const KE907: FlightLeg = {
  id: 'KAL907-20261204',
  ident: 'KAL907',
  identIata: 'KE907',
  ...KAL,
  origin: ICN,
  destination: LHR,
  registration: 'HL8347',
  aircraftType: 'B77W',
  inboundId: KE418.id,
  status: 'En Route / Delayed',
  scheduledOut: '2026-12-04T01:40:00Z',
  actualOut: '2026-12-04T04:29:00Z',
  scheduledIn: '2026-12-04T16:30:00Z',
  estimatedIn: '2026-12-04T19:20:00Z',
};

const KE908: FlightLeg = {
  id: 'KAL908-20261204',
  ident: 'KAL908',
  identIata: 'KE908',
  ...KAL,
  origin: LHR,
  destination: ICN,
  registration: 'HL8347',
  aircraftType: 'B77W',
  inboundId: KE907.id,
  status: 'Scheduled / Delayed',
  scheduledOut: '2026-12-04T18:50:00Z',
  estimatedOut: '2026-12-04T21:00:00Z',
  scheduledIn: '2026-12-05T07:25:00Z',
  estimatedIn: '2026-12-05T09:35:00Z',
};

// Twelve previous days, 22 Nov – 3 Dec.
const KE907_DEP_DELAY = [20, 25, 30, 15, 28, 35, 22, 26, 18, 10, 0, 30];
const KE907_GATE_TO_GATE = [880, 885, 890, 892, 878, 895, 900, 887, 883, 891, 896, 889];
const TURNAROUND = [108, 115, 118, 120, 120, 122, 125, 118, 130, 140, 162, 121];
const KE908_GATE_TO_GATE = [703, 710, 716, 720, 722, 725, 728, 730, 733, 736, 718, 724];

function history(): FlightLeg[] {
  const legs: FlightLeg[] = [];
  for (let k = 0; k < 12; k++) {
    const day = new Date(Date.UTC(2026, 10, 22 + k)).toISOString().slice(0, 10);
    const next = new Date(Date.UTC(2026, 10, 23 + k)).toISOString().slice(0, 10);
    const s907 = `${day}T01:40:00Z`;
    const out907 = addMinutes(s907, KE907_DEP_DELAY[k]!);
    const in907 = addMinutes(out907, KE907_GATE_TO_GATE[k]!);
    const out908 = addMinutes(in907, TURNAROUND[k]!);
    const in908 = addMinutes(out908, KE908_GATE_TO_GATE[k]!);
    legs.push(
      {
        ...KE907,
        id: `KAL907-${day.replaceAll('-', '')}`,
        registration: undefined,
        inboundId: undefined,
        status: 'Arrived',
        scheduledOut: s907,
        actualOut: out907,
        scheduledIn: `${day}T16:30:00Z`,
        estimatedIn: undefined,
        actualIn: in907,
      },
      {
        ...KE908,
        id: `KAL908-${day.replaceAll('-', '')}`,
        registration: undefined,
        inboundId: undefined,
        status: 'Arrived',
        scheduledOut: `${day}T18:50:00Z`,
        estimatedOut: undefined,
        actualOut: out908,
        scheduledIn: `${next}T07:25:00Z`,
        estimatedIn: undefined,
        actualIn: in908,
      },
    );
  }
  return legs;
}

/** Other departures from Incheon around KE907's slot: 2 of 20 more than 15 minutes late. */
function icnDepartures(): FlightLeg[] {
  const delays = [0, 3, -2, 5, 8, 1, 0, 22, 4, 6, -1, 2, 10, 0, 7, 3, 35, 5, 1, 9];
  return delays.map((d, k) => {
    const sched = addMinutes('2026-12-04T00:15:00Z', k * 8);
    return {
      id: `ICN-DEP-${k}`,
      ident: `XX${100 + k}`,
      origin: ICN,
      destination: { iata: 'NRT', icao: 'RJAA', timezone: 'Asia/Tokyo' },
      scheduledOut: sched,
      actualOut: addMinutes(sched, d),
      scheduledIn: addMinutes(sched, 140),
    };
  });
}

const metar = (time: string, raw: string): Metar => ({ station: 'RKSI', time, raw, visibilityM: 9999, windKt: 8 });

export const KE908_FIXTURE: FixtureData = {
  flights: [KE418, KE907, KE908],
  history: history(),
  departures: { RKSI: icnDepartures(), ICN: icnDepartures() },
  metars: {
    RKSI: [
      metar('2026-12-03T23:30:00Z', 'METAR RKSI 032330Z 32008KT CAVOK M02/M09 Q1027'),
      metar('2026-12-04T00:30:00Z', 'METAR RKSI 040030Z 32009KT CAVOK M01/M09 Q1027'),
      metar('2026-12-04T01:30:00Z', 'METAR RKSI 040130Z 31008KT CAVOK 01/M09 Q1026'),
      metar('2026-12-04T02:30:00Z', 'METAR RKSI 040230Z 31010KT CAVOK 02/M08 Q1025'),
      metar('2026-12-04T03:30:00Z', 'METAR RKSI 040330Z 30010KT CAVOK 03/M08 Q1024'),
    ],
  },
};
