-- Flight legs, stored once each, whichever query brought them in.
-- Times are epoch milliseconds so range queries compare numbers, not ISO strings.
CREATE TABLE IF NOT EXISTS legs (
  id TEXT PRIMARY KEY,
  ident TEXT NOT NULL,
  ident_iata TEXT,
  registration TEXT,
  origin_icao TEXT,
  origin_iata TEXT,
  scheduled_out INTEGER,
  -- 1 once the leg can't change any more: arrived, cancelled, or long past.
  final INTEGER NOT NULL DEFAULT 0,
  fetched_at INTEGER NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS legs_ident ON legs (ident, scheduled_out);
CREATE INDEX IF NOT EXISTS legs_ident_iata ON legs (ident_iata, scheduled_out);
CREATE INDEX IF NOT EXISTS legs_registration ON legs (registration, scheduled_out);
CREATE INDEX IF NOT EXISTS legs_origin_icao ON legs (origin_icao, scheduled_out);
CREATE INDEX IF NOT EXISTS legs_origin_iata ON legs (origin_iata, scheduled_out);

-- Which time ranges have already been fetched for a query, e.g. ('ident', 'BAW117', start, end).
-- A request only goes upstream for the parts of its window that aren't covered here.
CREATE TABLE IF NOT EXISTS coverage (
  kind TEXT NOT NULL,
  subject TEXT NOT NULL,
  range_start INTEGER NOT NULL,
  range_end INTEGER NOT NULL,
  fetched_at INTEGER NOT NULL,
  -- 1 when the whole range was more than 36 hours in the past at fetch time, so it won't change.
  final INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS coverage_lookup ON coverage (kind, subject, range_end);
