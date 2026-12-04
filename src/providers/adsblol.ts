import type { LivePosition } from '../core/types';
import type { Fetcher, TrackProvider } from './interfaces';
import { TTL } from './ttl';

// adsb.lol v2 API (github.com/adsblol/api). No key is needed today, though the project says
// one may be required later. Data is ODbL. Responses use the readsb format: { ac: [...] }.
const BASE = 'https://api.adsb.lol/v2';
const SOURCE = 'adsb.lol';

interface RawAircraft {
  hex?: string;
  flight?: string;
  r?: string;
  lat?: number;
  lon?: number;
  alt_baro?: number | 'ground';
  gs?: number;
  seen?: number;
}

export class AdsbLolProvider implements TrackProvider {
  readonly name = SOURCE;
  constructor(private fetcher: Fetcher) {}

  async livePosition(q: { registration?: string; icao24?: string; callsign?: string }): Promise<LivePosition | undefined> {
    const path = q.icao24
      ? `hex/${q.icao24.toLowerCase()}`
      : q.registration
        ? `reg/${q.registration.toUpperCase()}`
        : q.callsign
          ? `callsign/${q.callsign.toUpperCase()}`
          : undefined;
    if (!path) return undefined;
    const res = await this.fetcher.json<{ ac?: RawAircraft[] }>({
      source: SOURCE,
      what: `live position ${path}`,
      key: `adsblol:${path}`,
      ttlSeconds: TTL.position,
      request: () => fetch(`${BASE}/${path}`, { headers: { accept: 'application/json' } }),
    });
    const a = res.ac?.[0];
    if (!a?.hex) return undefined;
    return {
      hex: a.hex,
      callsign: a.flight?.trim() || undefined,
      registration: a.r,
      lat: a.lat,
      lon: a.lon,
      altitudeFt: typeof a.alt_baro === 'number' ? a.alt_baro : a.alt_baro === 'ground' ? 0 : undefined,
      groundSpeedKt: a.gs,
      seenSecondsAgo: a.seen,
    };
  }
}
