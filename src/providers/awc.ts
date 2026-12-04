import type { Metar } from '../core/types';
import type { Fetcher, WeatherProvider } from './interfaces';
import { TTL, ttlForInstant } from './ttl';

// aviationweather.gov Data API (redeveloped in 2025): /api/data/metar?ids=…&format=json.
// No key. Fields read here: icaoId, obsTime (unix s), reportTime, rawOb, visib (statute miles,
// may be "10+"), wspd/wgst (kt), wxString, clouds[{cover, base}].
const BASE = 'https://aviationweather.gov/api/data';
const SOURCE = 'aviationweather.gov';

interface RawMetar {
  icaoId?: string;
  obsTime?: number;
  reportTime?: string;
  rawOb?: string;
  visib?: number | string;
  wspd?: number | string;
  wgst?: number | null;
  wxString?: string | null;
  clouds?: { cover?: string; base?: number | null }[];
}

const STATUTE_MILE_M = 1609.34;

export function mapMetar(r: RawMetar): Metar | undefined {
  const time = r.obsTime ? new Date(r.obsTime * 1000).toISOString() : r.reportTime ? new Date(r.reportTime).toISOString() : undefined;
  if (!time || !r.icaoId) return undefined;
  const vis = typeof r.visib === 'number' ? r.visib : typeof r.visib === 'string' ? parseFloat(r.visib) : NaN;
  const ceiling = (r.clouds ?? [])
    .filter((c) => c.cover && /BKN|OVC|OVX|VV/.test(c.cover) && typeof c.base === 'number')
    .map((c) => c.base as number);
  return {
    station: r.icaoId,
    time,
    raw: r.rawOb ?? '',
    visibilityM: Number.isFinite(vis) ? Math.round(vis * STATUTE_MILE_M) : undefined,
    windKt: typeof r.wspd === 'number' ? r.wspd : undefined,
    gustKt: r.wgst ?? undefined,
    weather: r.wxString ?? undefined,
    ceilingFt: ceiling.length ? Math.min(...ceiling) : undefined,
  };
}

export class AwcWeatherProvider implements WeatherProvider {
  readonly name = SOURCE;
  constructor(private fetcher: Fetcher) {}

  async metars(icao: string, start: string, end: string): Promise<Metar[]> {
    const s = Date.parse(start);
    const e = Math.min(Date.parse(end), Date.now());
    if (e <= s) return [];
    const hours = Math.max(1, Math.ceil((e - s) / 3600_000));
    // Round the end to the hour so nearby requests share a cache entry.
    const endHour = new Date(Math.ceil(e / 3600_000) * 3600_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const qs = new URLSearchParams({ ids: icao, format: 'json', hours: String(hours + 1), date: endHour });
    const rows = await this.fetcher.json<RawMetar[]>({
      source: SOURCE,
      what: `METARs ${icao}`,
      key: `awc:metar:${qs}`,
      ttlSeconds: Math.max(TTL.weather, ttlForInstant(endHour, Date.now())),
      emptyOn: [204, 404],
      empty: [],
      request: () =>
        fetch(`${BASE}/metar?${qs}`, { headers: { 'user-agent': 'flight-delay-explainer (personal use)', accept: 'application/json' } }),
    });
    return rows
      .map(mapMetar)
      .filter((m): m is Metar => !!m && Date.parse(m.time) >= s - 3600_000 && Date.parse(m.time) <= e);
  }
}
