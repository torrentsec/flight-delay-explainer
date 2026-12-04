/** Cache lifetimes, in seconds. */
export const TTL = {
  /** Schedules and history for days that are over. */
  past: 24 * 3600,
  /** Today's or live flights. */
  live: 3 * 60,
  weather: 10 * 60,
  position: 2 * 60,
} as const;

/** Data about an instant more than 36 hours ago won't change, so it can be kept for a day. */
export function ttlForInstant(iso: string, now: number): number {
  return Date.parse(iso) < now - 36 * 3600_000 ? TTL.past : TTL.live;
}
