import type { AirportRef } from './types';

export interface AirportInfo {
  iata: string;
  icao: string;
  lat: number;
  lon: number;
  /** ISO 3166-1 alpha-2 country code. */
  country: string;
  timezone: string;
  name: string;
}

// A small built-in table so the common cases need no extra API call.
// Unknown airports are looked up through the FlightDataProvider instead.
const AIRPORTS: AirportInfo[] = [
  ['LHR', 'EGLL', 51.4706, -0.4619, 'GB', 'Europe/London', 'London Heathrow'],
  ['LGW', 'EGKK', 51.1481, -0.1903, 'GB', 'Europe/London', 'London Gatwick'],
  ['STN', 'EGSS', 51.885, 0.235, 'GB', 'Europe/London', 'London Stansted'],
  ['LTN', 'EGGW', 51.8747, -0.3683, 'GB', 'Europe/London', 'London Luton'],
  ['LCY', 'EGLC', 51.5053, 0.0553, 'GB', 'Europe/London', 'London City'],
  ['MAN', 'EGCC', 53.3537, -2.275, 'GB', 'Europe/London', 'Manchester'],
  ['EDI', 'EGPH', 55.95, -3.3725, 'GB', 'Europe/London', 'Edinburgh'],
  ['GLA', 'EGPF', 55.8719, -4.4331, 'GB', 'Europe/London', 'Glasgow'],
  ['BHX', 'EGBB', 52.4539, -1.748, 'GB', 'Europe/London', 'Birmingham'],
  ['BRS', 'EGGD', 51.3827, -2.7191, 'GB', 'Europe/London', 'Bristol'],
  ['BFS', 'EGAA', 54.6575, -6.2158, 'GB', 'Europe/London', 'Belfast International'],
  ['DUB', 'EIDW', 53.4213, -6.2701, 'IE', 'Europe/Dublin', 'Dublin'],
  ['CDG', 'LFPG', 49.0097, 2.5479, 'FR', 'Europe/Paris', 'Paris Charles de Gaulle'],
  ['ORY', 'LFPO', 48.7262, 2.3652, 'FR', 'Europe/Paris', 'Paris Orly'],
  ['NCE', 'LFMN', 43.6584, 7.2159, 'FR', 'Europe/Paris', 'Nice'],
  ['AMS', 'EHAM', 52.3105, 4.7683, 'NL', 'Europe/Amsterdam', 'Amsterdam Schiphol'],
  ['FRA', 'EDDF', 50.0379, 8.5622, 'DE', 'Europe/Berlin', 'Frankfurt'],
  ['MUC', 'EDDM', 48.3538, 11.7861, 'DE', 'Europe/Berlin', 'Munich'],
  ['BER', 'EDDB', 52.3667, 13.5033, 'DE', 'Europe/Berlin', 'Berlin Brandenburg'],
  ['MAD', 'LEMD', 40.4719, -3.5626, 'ES', 'Europe/Madrid', 'Madrid Barajas'],
  ['BCN', 'LEBL', 41.2974, 2.0833, 'ES', 'Europe/Madrid', 'Barcelona'],
  ['PMI', 'LEPA', 39.5517, 2.7388, 'ES', 'Europe/Madrid', 'Palma de Mallorca'],
  ['AGP', 'LEMG', 36.6749, -4.4991, 'ES', 'Europe/Madrid', 'Málaga'],
  ['LIS', 'LPPT', 38.7756, -9.1354, 'PT', 'Europe/Lisbon', 'Lisbon'],
  ['FCO', 'LIRF', 41.8003, 12.2389, 'IT', 'Europe/Rome', 'Rome Fiumicino'],
  ['MXP', 'LIMC', 45.63, 8.7231, 'IT', 'Europe/Rome', 'Milan Malpensa'],
  ['ZRH', 'LSZH', 47.4647, 8.5492, 'CH', 'Europe/Zurich', 'Zurich'],
  ['GVA', 'LSGG', 46.2381, 6.109, 'CH', 'Europe/Zurich', 'Geneva'],
  ['VIE', 'LOWW', 48.1103, 16.5697, 'AT', 'Europe/Vienna', 'Vienna'],
  ['CPH', 'EKCH', 55.618, 12.656, 'DK', 'Europe/Copenhagen', 'Copenhagen'],
  ['OSL', 'ENGM', 60.1976, 11.1004, 'NO', 'Europe/Oslo', 'Oslo Gardermoen'],
  ['ARN', 'ESSA', 59.6519, 17.9186, 'SE', 'Europe/Stockholm', 'Stockholm Arlanda'],
  ['HEL', 'EFHK', 60.3172, 24.9633, 'FI', 'Europe/Helsinki', 'Helsinki'],
  ['KEF', 'BIKF', 63.985, -22.6056, 'IS', 'Atlantic/Reykjavik', 'Keflavík'],
  ['WAW', 'EPWA', 52.1657, 20.9671, 'PL', 'Europe/Warsaw', 'Warsaw Chopin'],
  ['PRG', 'LKPR', 50.1008, 14.26, 'CZ', 'Europe/Prague', 'Prague'],
  ['BUD', 'LHBP', 47.4298, 19.2611, 'HU', 'Europe/Budapest', 'Budapest'],
  ['ATH', 'LGAV', 37.9364, 23.9445, 'GR', 'Europe/Athens', 'Athens'],
  ['BRU', 'EBBR', 50.901, 4.4844, 'BE', 'Europe/Brussels', 'Brussels'],
  ['IST', 'LTFM', 41.2753, 28.7519, 'TR', 'Europe/Istanbul', 'Istanbul'],
  ['DXB', 'OMDB', 25.2528, 55.3644, 'AE', 'Asia/Dubai', 'Dubai'],
  ['DOH', 'OTHH', 25.2731, 51.6081, 'QA', 'Asia/Qatar', 'Doha Hamad'],
  ['ICN', 'RKSI', 37.4602, 126.4407, 'KR', 'Asia/Seoul', 'Seoul Incheon'],
  ['GMP', 'RKSS', 37.5583, 126.7906, 'KR', 'Asia/Seoul', 'Seoul Gimpo'],
  ['GUM', 'PGUM', 13.4834, 144.796, 'GU', 'Pacific/Guam', 'Guam'],
  ['NRT', 'RJAA', 35.772, 140.3929, 'JP', 'Asia/Tokyo', 'Tokyo Narita'],
  ['HND', 'RJTT', 35.5494, 139.7798, 'JP', 'Asia/Tokyo', 'Tokyo Haneda'],
  ['HKG', 'VHHH', 22.308, 113.9185, 'HK', 'Asia/Hong_Kong', 'Hong Kong'],
  ['SIN', 'WSSS', 1.3644, 103.9915, 'SG', 'Asia/Singapore', 'Singapore Changi'],
  ['BKK', 'VTBS', 13.69, 100.7501, 'TH', 'Asia/Bangkok', 'Bangkok Suvarnabhumi'],
  ['PEK', 'ZBAA', 40.0799, 116.6031, 'CN', 'Asia/Shanghai', 'Beijing Capital'],
  ['PVG', 'ZSPD', 31.1443, 121.8083, 'CN', 'Asia/Shanghai', 'Shanghai Pudong'],
  ['DEL', 'VIDP', 28.5562, 77.1, 'IN', 'Asia/Kolkata', 'Delhi'],
  ['SYD', 'YSSY', -33.9399, 151.1753, 'AU', 'Australia/Sydney', 'Sydney'],
  ['JFK', 'KJFK', 40.6413, -73.7781, 'US', 'America/New_York', 'New York JFK'],
  ['EWR', 'KEWR', 40.6895, -74.1745, 'US', 'America/New_York', 'Newark'],
  ['BOS', 'KBOS', 42.3656, -71.0096, 'US', 'America/New_York', 'Boston'],
  ['ORD', 'KORD', 41.9742, -87.9073, 'US', 'America/Chicago', "Chicago O'Hare"],
  ['LAX', 'KLAX', 33.9416, -118.4085, 'US', 'America/Los_Angeles', 'Los Angeles'],
  ['SFO', 'KSFO', 37.6213, -122.379, 'US', 'America/Los_Angeles', 'San Francisco'],
  ['YYZ', 'CYYZ', 43.6777, -79.6248, 'CA', 'America/Toronto', 'Toronto Pearson'],
].map(([iata, icao, lat, lon, country, timezone, name]) => ({
  iata,
  icao,
  lat,
  lon,
  country,
  timezone,
  name,
})) as AirportInfo[];

const BY_CODE = new Map<string, AirportInfo>();
for (const a of AIRPORTS) {
  BY_CODE.set(a.iata, a);
  BY_CODE.set(a.icao, a);
}

export function findAirport(ref: AirportRef | string | undefined): AirportInfo | undefined {
  if (!ref) return undefined;
  if (typeof ref === 'string') return BY_CODE.get(ref.toUpperCase());
  return (ref.icao && BY_CODE.get(ref.icao)) || (ref.iata && BY_CODE.get(ref.iata)) || undefined;
}

const EARTH_RADIUS_KM = 6371.0088;

/** Great-circle distance in km (haversine), as Regulation 261 uses. */
export function greatCircleKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

export type DistanceBand = 'short' | 'medium' | 'long';

/** ≤1,500 km, 1,500–3,500 km, or >3,500 km. The boundaries belong to the lower band. */
export function distanceBand(km: number): DistanceBand {
  if (km <= 1500) return 'short';
  if (km <= 3500) return 'medium';
  return 'long';
}
