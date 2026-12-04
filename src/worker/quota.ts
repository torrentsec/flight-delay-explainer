/** Share of a daily budget at which we start warning. */
export const WARN_AT = 0.8;

export interface Budget {
  source: string;
  daily: number;
}

/**
 * Adds this request's upstream calls to a per-source daily counter in KV and returns warnings
 * for any source near its budget. KV is eventually consistent, so counts are approximate,
 * which is fine for a warning. One write per source per request keeps KV writes low.
 */
export async function recordUsage(
  kv: KVNamespace | undefined,
  counts: Record<string, number>,
  budgets: Budget[],
  now = new Date(),
): Promise<string[]> {
  const warnings: string[] = [];
  const day = now.toISOString().slice(0, 10);
  for (const [source, n] of Object.entries(counts)) {
    if (n <= 0) continue;
    const key = `quota:${source}:${day}`;
    let total = n;
    if (kv) {
      const prev = Number((await kv.get(key).catch(() => null)) ?? 0);
      total = prev + n;
      await kv.put(key, String(total), { expirationTtl: 2 * 86400 }).catch(() => undefined);
    }
    const budget = budgets.find((b) => b.source === source);
    if (budget && total >= budget.daily * WARN_AT) {
      const msg = `${source}: ${total} calls today, ${Math.round((total / budget.daily) * 100)}% of the ${budget.daily} daily budget.`;
      console.warn(`[quota] ${msg}`);
      warnings.push(msg);
    }
  }
  return warnings;
}
