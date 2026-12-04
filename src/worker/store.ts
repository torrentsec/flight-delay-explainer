import type { FlightLeg } from '../core/types';

/** After this long, a flight's times won't change any more. Matches `ttlForInstant`. */
export const SETTLE_MS = 36 * 3600_000;

export interface Range {
  start: number;
  end: number;
}

export interface StoredLeg {
  leg: FlightLeg;
  final: boolean;
  fetchedAt: number;
}

export type CoverageKind = 'ident' | 'registration' | 'departures';

const ms = (iso: string | undefined) => (iso ? Date.parse(iso) : undefined);

/** True once a leg can't change: it has arrived, been cancelled, or is long past. */
export function isFinalLeg(l: FlightLeg, now: number): boolean {
  if (l.actualIn || l.cancelled) return true;
  const t = ms(l.scheduledIn) ?? ms(l.scheduledOut);
  return t !== undefined && t < now - SETTLE_MS;
}

/** The parts of [start, end) that none of the ranges cover. */
export function uncovered(start: number, end: number, ranges: Range[]): Range[] {
  const out: Range[] = [];
  let cursor = start;
  for (const r of [...ranges].sort((a, b) => a.start - b.start)) {
    if (r.end <= cursor) continue;
    if (r.start >= end) break;
    if (r.start > cursor) out.push({ start: cursor, end: r.start });
    cursor = Math.max(cursor, r.end);
    if (cursor >= end) break;
  }
  if (cursor < end) out.push({ start: cursor, end });
  return out;
}

const LEG_COLUMNS = 'data, final, fetched_at';

/**
 * Flight legs in D1, one row per leg whichever query fetched it, plus a record of which
 * time ranges have been fetched for each query. That lets a lookup reuse legs that other
 * lookups brought in, and fetch only the part of its window that isn't stored yet.
 */
export class FlightStore {
  constructor(private db: D1Database) {}

  async upsert(legs: FlightLeg[], fetchedAt: number): Promise<void> {
    if (!legs.length) return;
    // A newer copy replaces an older one, except that an unfinished copy never replaces a final one.
    const stmt = this.db.prepare(
      `INSERT INTO legs (id, ident, ident_iata, registration, origin_icao, origin_iata, scheduled_out, final, fetched_at, data)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
       ON CONFLICT (id) DO UPDATE SET
         ident = excluded.ident, ident_iata = excluded.ident_iata, registration = excluded.registration,
         origin_icao = excluded.origin_icao, origin_iata = excluded.origin_iata, scheduled_out = excluded.scheduled_out,
         final = excluded.final, fetched_at = excluded.fetched_at, data = excluded.data
       WHERE excluded.final >= legs.final`,
    );
    await this.db.batch(
      legs.map((l) =>
        stmt.bind(
          l.id,
          l.ident,
          l.identIata ?? null,
          l.registration ?? null,
          l.origin.icao ?? null,
          l.origin.iata ?? null,
          ms(l.scheduledOut) ?? null,
          isFinalLeg(l, fetchedAt) ? 1 : 0,
          fetchedAt,
          JSON.stringify(l),
        ),
      ),
    );
  }

  async get(id: string): Promise<StoredLeg | undefined> {
    const row = await this.db.prepare(`SELECT ${LEG_COLUMNS} FROM legs WHERE id = ?1`).bind(id).first<LegRow>();
    return row ? toStored(row) : undefined;
  }

  byIdent(ident: string, start: number, end: number) {
    return this.legs('(ident = ?1 OR ident_iata = ?1)', ident, start, end);
  }

  byRegistration(registration: string, start: number, end: number) {
    return this.legs('registration = ?1', registration, start, end);
  }

  departures(airport: string, start: number, end: number) {
    return this.legs('(origin_icao = ?1 OR origin_iata = ?1)', airport, start, end);
  }

  private async legs(where: string, subject: string, start: number, end: number): Promise<FlightLeg[]> {
    const { results } = await this.db
      .prepare(`SELECT ${LEG_COLUMNS} FROM legs WHERE ${where} AND scheduled_out >= ?2 AND scheduled_out < ?3 ORDER BY scheduled_out`)
      .bind(subject, start, end)
      .all<LegRow>();
    return results.map((r) => toStored(r).leg);
  }

  /**
   * The parts of [start, end) that still need fetching. A stored range counts if it's final,
   * or was fetched less than `maxAgeMs` ago. `fetchedAt` is the oldest fetch the stored part relies on.
   */
  async gaps(kind: CoverageKind, subject: string, start: number, end: number, maxAgeMs: number, now: number) {
    const { results } = await this.db
      .prepare(
        `SELECT range_start, range_end, fetched_at FROM coverage
         WHERE kind = ?1 AND subject = ?2 AND range_end > ?3 AND range_start < ?4 AND (final = 1 OR fetched_at > ?5)`,
      )
      .bind(kind, subject, start, end, now - maxAgeMs)
      .all<{ range_start: number; range_end: number; fetched_at: number }>();
    const ranges = results.map((r) => ({ start: r.range_start, end: r.range_end }));
    const fetchedAt = results.length ? Math.min(...results.map((r) => r.fetched_at)) : undefined;
    return { gaps: uncovered(start, end, ranges), fetchedAt };
  }

  /** Records that [start, end) was fetched. The part more than 36 hours old is marked final. */
  async cover(kind: CoverageKind, subject: string, start: number, end: number, fetchedAt: number): Promise<void> {
    if (end <= start) return;
    const settled = fetchedAt - SETTLE_MS;
    const parts: [number, number, number][] = [];
    if (start < settled) parts.push([start, Math.min(end, settled), 1]);
    if (end > settled) parts.push([Math.max(start, settled), end, 0]);
    const insert = this.db.prepare(
      'INSERT INTO coverage (kind, subject, range_start, range_end, fetched_at, final) VALUES (?1, ?2, ?3, ?4, ?5, ?6)',
    );
    await this.db.batch([
      // Older ranges inside this one are superseded.
      this.db
        .prepare('DELETE FROM coverage WHERE kind = ?1 AND subject = ?2 AND range_start >= ?3 AND range_end <= ?4')
        .bind(kind, subject, start, end),
      ...parts.map(([s, e, f]) => insert.bind(kind, subject, s, e, fetchedAt, f)),
    ]);
  }

  /** Drops legs and coverage older than the cutoff. */
  async prune(before: number): Promise<void> {
    await this.db.batch([
      this.db.prepare('DELETE FROM legs WHERE scheduled_out < ?1 OR (scheduled_out IS NULL AND fetched_at < ?1)').bind(before),
      this.db.prepare('DELETE FROM coverage WHERE range_end < ?1').bind(before),
    ]);
  }
}

interface LegRow {
  data: string;
  final: number;
  fetched_at: number;
}

const toStored = (r: LegRow): StoredLeg => ({ leg: JSON.parse(r.data) as FlightLeg, final: r.final === 1, fetchedAt: r.fetched_at });
