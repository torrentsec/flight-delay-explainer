import { describe, expect, it } from 'vitest';
import { QuotaError } from '../src/providers/interfaces';
import { CachedFetcher } from '../src/worker/cache';
import { recordUsage } from '../src/worker/quota';

function fakeKv() {
  const store = new Map<string, string>();
  return {
    store,
    kv: {
      get: async (k: string, type?: string) => {
        const v = store.get(k);
        return v === undefined ? null : type === 'json' ? JSON.parse(v) : v;
      },
      put: async (k: string, v: string) => void store.set(k, v),
    } as unknown as KVNamespace,
  };
}

const ok = (body: unknown) => async () => new Response(JSON.stringify(body), { status: 200 });

describe('CachedFetcher', () => {
  it('serves fresh entries from KV without calling upstream', async () => {
    const { kv } = fakeKv();
    let t = 0;
    const f = new CachedFetcher(kv, () => t);
    expect(await f.json({ source: 'S', what: 'x', key: 'k', ttlSeconds: 60, request: ok({ a: 1 }) })).toEqual({ a: 1 });
    t = 30_000;
    expect(await f.json({ source: 'S', what: 'x', key: 'k', ttlSeconds: 60, request: ok({ a: 2 }) })).toEqual({ a: 1 });
    expect(f.counts.S).toBe(1);
    expect(f.calls[1]!.fromCache).toBe(true);
  });

  it('falls back to stale data on a rate limit and says so', async () => {
    const { kv } = fakeKv();
    let t = 0;
    const f = new CachedFetcher(kv, () => t);
    await f.json({ source: 'S', what: 'x', key: 'k', ttlSeconds: 60, request: ok({ a: 1 }) });
    t = 120_000;
    const v = await f.json({ source: 'S', what: 'x', key: 'k', ttlSeconds: 60, request: async () => new Response('', { status: 429 }) });
    expect(v).toEqual({ a: 1 });
    expect(f.calls[1]).toMatchObject({ stale: true, fromCache: true });
  });

  it('throws a QuotaError when there is nothing cached', async () => {
    const f = new CachedFetcher(fakeKv().kv);
    await expect(
      f.json({ source: 'S', what: 'x', key: 'k', ttlSeconds: 60, request: async () => new Response('', { status: 429 }) }),
    ).rejects.toBeInstanceOf(QuotaError);
  });

  it('maps "no data" statuses to the empty value', async () => {
    const f = new CachedFetcher(undefined);
    expect(await f.json({ source: 'S', what: 'x', key: 'k', ttlSeconds: 60, emptyOn: [404], empty: [], request: async () => new Response('', { status: 404 }) })).toEqual([]);
  });
});

describe('recordUsage', () => {
  it('warns when a source nears its daily budget', async () => {
    const { kv } = fakeKv();
    const now = new Date('2026-12-04T12:00:00Z');
    expect(await recordUsage(kv, { S: 7 }, [{ source: 'S', daily: 10 }], now)).toEqual([]);
    const w = await recordUsage(kv, { S: 2 }, [{ source: 'S', daily: 10 }], now);
    expect(w[0]).toMatch(/9 calls today, 90%/);
  });
});
