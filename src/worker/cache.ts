import type { Fetcher, SourceCall } from '../providers/interfaces';
import { QuotaError } from '../providers/interfaces';

/** How long an expired entry is kept so it can stand in when an upstream fails. */
const STALE_KEEP_SECONDS = 3 * 86400;

interface Entry<T> {
  v: T;
  at: number;
}

/**
 * Wraps upstream calls with a KV cache, records every call for the UI,
 * and falls back to stale data on quota, rate-limit or network errors.
 */
export class CachedFetcher implements Fetcher {
  readonly calls: SourceCall[] = [];
  /** Upstream calls made in this request, per source (cache hits excluded). */
  readonly counts: Record<string, number> = {};

  constructor(
    private kv: KVNamespace | undefined,
    private now: () => number = Date.now,
  ) {}

  async json<T>(opts: Parameters<Fetcher['json']>[0] & { empty?: T }): Promise<T> {
    const { source, what, key, ttlSeconds } = opts;
    const kv = opts.cache === false ? undefined : this.kv;
    let cached: Entry<T> | null = null;
    try {
      cached = kv ? await kv.get<Entry<T>>(key, 'json') : null;
    } catch {
      cached = null;
    }
    if (cached && this.now() - cached.at < ttlSeconds * 1000) {
      this.calls.push({ source, what, fetchedAt: new Date(cached.at).toISOString(), fromCache: true });
      return cached.v;
    }

    this.counts[source] = (this.counts[source] ?? 0) + 1;
    try {
      const res = await opts.request();
      let value: T;
      if (res.status === 429 || res.status === 402) {
        throw new QuotaError(source, `${source} rate limit or quota reached (HTTP ${res.status})`);
      } else if (opts.emptyOn?.includes(res.status)) {
        value = opts.empty as T;
      } else if (!res.ok) {
        throw new Error(`${source} returned HTTP ${res.status}`);
      } else {
        value = (await res.json()) as T;
      }
      const at = this.now();
      if (kv) {
        await kv
          .put(key, JSON.stringify({ v: value, at } satisfies Entry<T>), {
            expirationTtl: Math.max(60, ttlSeconds + STALE_KEEP_SECONDS),
          })
          .catch(() => undefined);
      }
      this.calls.push({ source, what, fetchedAt: new Date(at).toISOString(), fromCache: false });
      return value;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (cached) {
        this.calls.push({
          source,
          what,
          fetchedAt: new Date(cached.at).toISOString(),
          fromCache: true,
          stale: true,
          error: message,
        });
        return cached.v;
      }
      this.calls.push({ source, what, fetchedAt: new Date(this.now()).toISOString(), fromCache: false, error: message });
      throw err;
    }
  }
}
