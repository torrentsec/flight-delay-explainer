import type { TrackFlight } from '../core/types';
import type { Fetcher, TrackProvider } from './interfaces';
import { QuotaError } from './interfaces';
import { TTL } from './ttl';

// OpenSky REST API, checked against openskynetwork/opensky-api docs (docs/free/rest.rst, 2026):
// OAuth2 client credentials only (Basic auth was removed in March 2026); tokens last 30 minutes.
// /flights/* data comes from a nightly batch, so it only covers previous days. One query may span
// at most 2 days. A standard account has 4,000 credits a day, and a query over 1–2 day partitions costs 30.
const BASE = 'https://opensky-network.org/api';
const TOKEN_URL = 'https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token';
const SOURCE = 'OpenSky Network';
const MAX_SPAN_S = 2 * 86400;

let token: { value: string; expires: number } | undefined;

type RawFlight = {
  icao24: string;
  firstSeen: number;
  estDepartureAirport: string | null;
  lastSeen: number;
  estArrivalAirport: string | null;
  callsign: string | null;
};

export class OpenSkyProvider implements TrackProvider {
  readonly name = SOURCE;
  constructor(
    private clientId: string,
    private clientSecret: string,
    private fetcher: Fetcher,
  ) {}

  private async accessToken(): Promise<string> {
    if (token && token.expires > Date.now() + 60_000) return token.value;
    const res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: this.clientId,
        client_secret: this.clientSecret,
      }),
    });
    if (!res.ok) throw new Error(`OpenSky token request failed (HTTP ${res.status})`);
    const body = (await res.json()) as { access_token: string; expires_in?: number };
    token = { value: body.access_token, expires: Date.now() + (body.expires_in ?? 1800) * 1000 };
    return token.value;
  }

  async flightsByAircraft(icao24: string, start: string, end: string): Promise<TrackFlight[]> {
    const endS = Math.floor(Date.parse(end) / 1000);
    // Today's flights aren't in the batch yet, so don't spend credits asking.
    const batchEdge = Math.floor(Date.now() / 86400_000) * 86400;
    const e = Math.min(endS, batchEdge);
    const b = Math.max(Math.floor(Date.parse(start) / 1000), e - MAX_SPAN_S);
    if (e <= b) return [];
    const hex = icao24.toLowerCase();
    const url = `${BASE}/flights/aircraft?icao24=${hex}&begin=${b}&end=${e}`;
    const rows = await this.fetcher.json<RawFlight[]>({
      source: SOURCE,
      what: `flights by aircraft ${hex}`,
      key: `opensky:aircraft:${hex}:${b}:${e}`,
      ttlSeconds: TTL.past,
      emptyOn: [404],
      empty: [],
      request: async () => {
        const res = await fetch(url, { headers: { authorization: `Bearer ${await this.accessToken()}` } });
        if (res.status === 401) token = undefined;
        if (res.status === 429) {
          const retry = Number(res.headers.get('X-Rate-Limit-Retry-After-Seconds') ?? '') || undefined;
          throw new QuotaError(SOURCE, 'OpenSky daily credits used up', retry);
        }
        return res;
      },
    });
    return rows.map((r) => ({
      icao24: r.icao24,
      callsign: r.callsign?.trim() || undefined,
      departureIcao: r.estDepartureAirport ?? undefined,
      arrivalIcao: r.estArrivalAirport ?? undefined,
      firstSeen: new Date(r.firstSeen * 1000).toISOString(),
      lastSeen: new Date(r.lastSeen * 1000).toISOString(),
    }));
  }
}
