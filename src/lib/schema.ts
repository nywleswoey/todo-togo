import type { Queryable } from "./db";

/**
 * Todos, proposals awaiting a tap, Chrome push subscriptions, and the
 * single Google Calendar grant, and the assistant's sent briefs, nudges,
 * check-ins and morning picks.
 *
 * Status, priority and source are text columns constrained by CHECK (simpler
 * migrations than a native pg enum). due_date and snoozed_until are date-only;
 * time_of_day is HH:MM text so both drivers return the same string.
 *
 * CREATE TABLE IF NOT EXISTS does not add columns to a table that already
 * exists. The ALTER block below is the one definition of the new columns and
 * checks, for a new database and an existing one, and it is safe to run again
 * after a partial run.
 */
const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS todos (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title             text NOT NULL,
  status            text NOT NULL DEFAULT 'open'
                      CHECK (status IN ('open', 'done', 'archived')),
  due_date          date,
  source_transcript text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS todos_open_sort
  ON todos (due_date ASC NULLS LAST, created_at DESC)
  WHERE status = 'open';

-- Existing rows take normal: the assistant has not ranked them yet.
ALTER TABLE todos ADD COLUMN IF NOT EXISTS priority text NOT NULL DEFAULT 'normal';
ALTER TABLE todos DROP CONSTRAINT IF EXISTS todos_priority_check;
ALTER TABLE todos ADD CONSTRAINT todos_priority_check
  CHECK (priority IN ('high', 'normal', 'low'));

ALTER TABLE todos ADD COLUMN IF NOT EXISTS time_of_day text;
ALTER TABLE todos DROP CONSTRAINT IF EXISTS todos_time_of_day_check;
ALTER TABLE todos ADD CONSTRAINT todos_time_of_day_check
  CHECK (time_of_day IS NULL OR time_of_day ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');

ALTER TABLE todos ADD COLUMN IF NOT EXISTS snoozed_until date;

-- Fill source only where it is still null, so a later apply does not retag a
-- todo whose source was set after the column appeared.
ALTER TABLE todos ADD COLUMN IF NOT EXISTS source text;
UPDATE todos
  SET source = CASE
    WHEN source_transcript IS NOT NULL THEN 'voice'
    ELSE 'tap'
  END
  WHERE source IS NULL;
ALTER TABLE todos ALTER COLUMN source SET DEFAULT 'tap';
ALTER TABLE todos ALTER COLUMN source SET NOT NULL;
ALTER TABLE todos DROP CONSTRAINT IF EXISTS todos_source_check;
ALTER TABLE todos ADD CONSTRAINT todos_source_check
  CHECK (source IN ('voice', 'tap', 'email', 'chore', 'calendar', 'claude'));

ALTER TABLE todos ADD COLUMN IF NOT EXISTS source_link text;

-- Sender and the one-line reason for an email todo. Never a message body.
ALTER TABLE todos ADD COLUMN IF NOT EXISTS source_detail text;

-- A chore's schedule. Null together means the todo does not repeat.
-- weekday is 0=Sunday .. 6=Saturday. day is the day of the month.
ALTER TABLE todos ADD COLUMN IF NOT EXISTS recurrence_freq text;
ALTER TABLE todos ADD COLUMN IF NOT EXISTS recurrence_weekday smallint;
ALTER TABLE todos ADD COLUMN IF NOT EXISTS recurrence_month smallint;
ALTER TABLE todos ADD COLUMN IF NOT EXISTS recurrence_day smallint;
ALTER TABLE todos DROP CONSTRAINT IF EXISTS todos_recurrence_check;
ALTER TABLE todos ADD CONSTRAINT todos_recurrence_check CHECK (
  (recurrence_freq IS NULL
    AND recurrence_weekday IS NULL
    AND recurrence_month IS NULL
    AND recurrence_day IS NULL)
  OR (recurrence_freq = 'daily'
    AND recurrence_weekday IS NULL
    AND recurrence_month IS NULL
    AND recurrence_day IS NULL)
  OR (recurrence_freq = 'weekly'
    AND recurrence_weekday BETWEEN 0 AND 6
    AND recurrence_month IS NULL
    AND recurrence_day IS NULL)
  OR (recurrence_freq = 'monthly'
    AND recurrence_weekday IS NULL
    AND recurrence_month IS NULL
    AND recurrence_day BETWEEN 1 AND 31)
  OR (recurrence_freq = 'yearly'
    AND recurrence_weekday IS NULL
    AND recurrence_month BETWEEN 1 AND 12
    AND recurrence_day BETWEEN 1 AND 31)
);

-- One link back per source. Voice and tap rows leave source_link null.
-- Created after the column add so an old table can be migrated.
CREATE UNIQUE INDEX IF NOT EXISTS todos_source_link_key
  ON todos (source, source_link)
  WHERE source_link IS NOT NULL;

-- A row is a proposal still awaiting a tap. Only complete and delete live
-- here: ranking, moves and merges are applied directly, and done or delete
-- waits for a tap.
CREATE TABLE IF NOT EXISTS suggestions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  todo_id     uuid NOT NULL REFERENCES todos (id) ON DELETE CASCADE,
  kind        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT suggestions_todo_kind_unique UNIQUE (todo_id, kind)
);

ALTER TABLE suggestions DROP CONSTRAINT IF EXISTS suggestions_kind_check;
ALTER TABLE suggestions ADD CONSTRAINT suggestions_kind_check
  CHECK (kind IN ('complete', 'delete'));

-- Chrome's PushSubscription JSON: endpoint plus the two keys. expiration_ms
-- is the Push API epoch, or null when the browser omits it.
-- max_actions is Notification.maxActions reported at subscribe time. Null means
-- the phone did not say, so a nudge still offers Done and Snooze.
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  endpoint       text NOT NULL UNIQUE,
  p256dh         text NOT NULL,
  auth           text NOT NULL,
  expiration_ms  bigint,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT push_subscriptions_keys_check CHECK (
    length(p256dh) > 0 AND length(auth) > 0 AND length(endpoint) > 0
  )
);

-- One row: whichever Google account signed in. The email is what Google
-- returns for that sign-in, never a value chosen in code.
CREATE TABLE IF NOT EXISTS calendar_grant (
  id             smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  refresh_token  text NOT NULL,
  account_email  text,
  connected_at   timestamptz NOT NULL DEFAULT now()
);

-- One row: the last scheduled sync's error, or null after a clean run.
-- Shown on the calendar line. Never a token or a connection string.
CREATE TABLE IF NOT EXISTS sync_state (
  id         smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  last_error text
);

ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS max_actions integer;
ALTER TABLE push_subscriptions DROP CONSTRAINT IF EXISTS push_subscriptions_max_actions_check;
ALTER TABLE push_subscriptions ADD CONSTRAINT push_subscriptions_max_actions_check
  CHECK (max_actions IS NULL OR max_actions >= 0);

-- One row per sent brief, nudge or check-in. A second tick in the same window
-- inserts nothing and sends nothing, so the 15-minute job is safe to run again.
CREATE TABLE IF NOT EXISTS assistant_deliveries (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_key    text NOT NULL UNIQUE,
  kind       text NOT NULL CHECK (kind IN ('brief', 'nudge', 'checkin')),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- The morning pass's picks, so the 9:00 PM check-in can say "2 of 3 done"
-- after some of them have been marked done.
CREATE TABLE IF NOT EXISTS assistant_picks (
  day       date NOT NULL,
  todo_id   uuid NOT NULL REFERENCES todos (id) ON DELETE CASCADE,
  position  smallint NOT NULL CHECK (position >= 1 AND position <= 3),
  PRIMARY KEY (day, todo_id),
  UNIQUE (day, position)
);
`;

/**
 * Apply the schema to any Queryable (Neon in prod, PGlite in tests).
 *
 * Runs one statement at a time — PGlite's parameterized `query` uses the
 * extended protocol, which rejects multiple commands in one call.
 */
export async function applySchema(db: Queryable): Promise<void> {
  const statements = SCHEMA_SQL.split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const stmt of statements) {
    await db.query(stmt);
  }
}
