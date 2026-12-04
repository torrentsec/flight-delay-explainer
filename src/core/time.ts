export const MIN = 60_000;

export const ms = (iso: string | undefined): number | undefined => (iso ? Date.parse(iso) : undefined);

/** Minutes from a to b, or undefined when either is missing. */
export function minutesBetween(a: string | undefined, b: string | undefined): number | undefined {
  const x = ms(a);
  const y = ms(b);
  return x === undefined || y === undefined ? undefined : Math.round((y - x) / MIN);
}

export const addMinutes = (iso: string, minutes: number): string =>
  new Date(Date.parse(iso) + minutes * MIN).toISOString();

export const isoFromMs = (t: number): string => new Date(t).toISOString();

/** The calendar date (YYYY-MM-DD) of an instant in an IANA zone. */
export function localDate(iso: string, timeZone = 'UTC'): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    new Date(iso),
  );
  return parts;
}

/** Offset of a zone from UTC in minutes at a given instant (e.g. +540 for Seoul). */
export function zoneOffsetMinutes(iso: string, timeZone: string): number {
  const d = new Date(iso);
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  );
  const asUtc = Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour!, +p.minute!, +p.second!);
  return Math.round((asUtc - d.getTime()) / MIN);
}

/** Converts a local wall-clock date and time ("2026-12-04", "21:00") in a zone to UTC ISO. */
export function localToUtc(date: string, hhmm: string, timeZone: string): string {
  const guess = `${date}T${hhmm}:00Z`;
  const offset = zoneOffsetMinutes(guess, timeZone);
  const first = addMinutes(guess, -offset);
  // A second pass settles instants near a daylight-saving change.
  return addMinutes(guess, -zoneOffsetMinutes(first, timeZone));
}

export function formatDuration(minutes: number): string {
  const sign = minutes < 0 ? '-' : '';
  const m = Math.abs(Math.round(minutes));
  return m >= 60 ? `${sign}${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m` : `${sign}${m}m`;
}
