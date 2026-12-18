import "server-only";
import type { Queryable } from "./db";
import type { Recurrence, Todo, TodoPriority, TodoSource } from "./types";

/**
 * Data access for the `todos` table. Every read casts date/timestamp columns to
 * text so both drivers (Neon, PGlite) hand back stable `YYYY-MM-DD` / ISO-ish
 * strings instead of driver-specific Date objects.
 */

const COLS = `
  id,
  title,
  status,
  due_date::text          AS due_date,
  source_transcript,
  priority,
  time_of_day,
  snoozed_until::text     AS snoozed_until,
  source,
  source_link,
  source_detail,
  source_url,
  recurrence_freq,
  recurrence_weekday,
  recurrence_month,
  recurrence_day,
  created_at::text        AS created_at,
  updated_at::text        AS updated_at
`;

interface Row {
  id: string;
  title: string;
  status: Todo["status"];
  due_date: string | null;
  source_transcript: string | null;
  priority: TodoPriority;
  time_of_day: string | null;
  snoozed_until: string | null;
  source: TodoSource;
  source_link: string | null;
  source_detail: string | null;
  source_url: string | null;
  recurrence_freq: Recurrence["freq"] | null;
  recurrence_weekday: number | null;
  recurrence_month: number | null;
  recurrence_day: number | null;
  created_at: string;
  updated_at: string;
}

function recurrenceFrom(row: Row): Recurrence | null {
  switch (row.recurrence_freq) {
    case "daily":
      return { freq: "daily" };
    case "weekly":
      return { freq: "weekly", weekday: row.recurrence_weekday ?? 0 };
    case "monthly":
      return { freq: "monthly", day: row.recurrence_day ?? 1 };
    case "yearly":
      return {
        freq: "yearly",
        month: row.recurrence_month ?? 1,
        day: row.recurrence_day ?? 1,
      };
    default:
      return null;
  }
}

function recurrenceColumns(recurrence: Recurrence | null | undefined): {
  freq: string | null;
  weekday: number | null;
  month: number | null;
  day: number | null;
} {
  if (!recurrence) {
    return { freq: null, weekday: null, month: null, day: null };
  }
  switch (recurrence.freq) {
    case "daily":
      return { freq: "daily", weekday: null, month: null, day: null };
    case "weekly":
      return {
        freq: "weekly",
        weekday: recurrence.weekday,
        month: null,
        day: null,
      };
    case "monthly":
      return { freq: "monthly", weekday: null, month: null, day: recurrence.day };
    case "yearly":
      return {
        freq: "yearly",
        weekday: null,
        month: recurrence.month,
        day: recurrence.day,
      };
  }
}

function toTodo(row: Row): Todo {
  return {
    id: row.id,
    title: row.title,
    status: row.status,
    dueDate: row.due_date,
    sourceTranscript: row.source_transcript,
    priority: row.priority,
    timeOfDay: row.time_of_day,
    snoozedUntil: row.snoozed_until,
    source: row.source,
    sourceLink: row.source_link,
    sourceDetail: row.source_detail,
    sourceUrl: row.source_url,
    recurrence: recurrenceFrom(row),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function blankToNull(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed ? trimmed : null;
}

/**
 * Open todos the Today view can act on: due today, still overdue, or a morning
 * pick, and not snoozed past today.
 */
export async function listDueForToday(db: Queryable, today: string): Promise<Todo[]> {
  const { rows } = await db.query<Row>(
    `SELECT ${COLS} FROM todos
     WHERE status = 'open'
       AND (snoozed_until IS NULL OR snoozed_until <= $1::date)
       AND (
         due_date <= $1::date
         OR id IN (SELECT todo_id FROM assistant_picks WHERE day = $1::date)
       )
     ORDER BY time_of_day ASC NULLS LAST, created_at ASC`,
    [today],
  );
  return rows.map(toTodo);
}

/** Open todos for the main screen: soonest-due first, undated last. */
export async function listOpen(db: Queryable): Promise<Todo[]> {
  const { rows } = await db.query<Row>(
    `SELECT ${COLS} FROM todos
     WHERE status = 'open'
     ORDER BY due_date ASC NULLS LAST, created_at DESC`,
  );
  return rows.map(toTodo);
}

export async function getTodo(db: Queryable, id: string): Promise<Todo | null> {
  const { rows } = await db.query<Row>(
    `SELECT ${COLS} FROM todos WHERE id = $1`,
    [id],
  );
  return rows[0] ? toTodo(rows[0]) : null;
}

export interface CreateTodoInput {
  /** Optional client-minted uuid (optimistic inserts). Defaults server-side. */
  id?: string;
  title: string;
  dueDate?: string | null;
  sourceTranscript?: string | null;
  priority?: TodoPriority;
  timeOfDay?: string | null;
  snoozedUntil?: string | null;
  /** Defaults to voice when a transcript is present, otherwise tap. */
  source?: TodoSource;
  sourceLink?: string | null;
  sourceDetail?: string | null;
  sourceUrl?: string | null;
  recurrence?: Recurrence | null;
}

export async function createTodo(
  db: Queryable,
  input: CreateTodoInput,
): Promise<Todo> {
  const source =
    input.source ?? (input.sourceTranscript ? "voice" : "tap");
  const recurrence = recurrenceColumns(input.recurrence);
  const { rows } = await db.query<Row>(
    `INSERT INTO todos (
       id, title, due_date, source_transcript,
       priority, time_of_day, snoozed_until, source, source_link,
       source_detail, source_url, recurrence_freq, recurrence_weekday,
       recurrence_month, recurrence_day
     )
     VALUES (
       COALESCE($1, gen_random_uuid()), $2, $3, $4,
       COALESCE($5, 'normal'), $6, $7, $8, $9,
       $10, $11, $12, $13, $14, $15
     )
     RETURNING ${COLS}`,
    [
      input.id ?? null,
      input.title,
      input.dueDate ?? null,
      input.sourceTranscript ?? null,
      input.priority ?? null,
      blankToNull(input.timeOfDay),
      input.snoozedUntil ?? null,
      source,
      blankToNull(input.sourceLink),
      blankToNull(input.sourceDetail),
      blankToNull(input.sourceUrl),
      recurrence.freq,
      recurrence.weekday,
      recurrence.month,
      recurrence.day,
    ],
  );
  return toTodo(rows[0]);
}

export async function findBySourceLink(
  db: Queryable,
  source: TodoSource,
  sourceLink: string,
): Promise<Todo | null> {
  const { rows } = await db.query<Row>(
    `SELECT ${COLS} FROM todos WHERE source = $1 AND source_link = $2`,
    [source, sourceLink],
  );
  return rows[0] ? toTodo(rows[0]) : null;
}

export async function listBySource(
  db: Queryable,
  source: TodoSource,
): Promise<Todo[]> {
  const { rows } = await db.query<Row>(
    `SELECT ${COLS} FROM todos WHERE source = $1 ORDER BY created_at ASC`,
    [source],
  );
  return rows.map(toTodo);
}

export interface UpdateTodoInput {
  title?: string;
  dueDate?: string | null;
  timeOfDay?: string | null;
  snoozedUntil?: string | null;
  sourceDetail?: string | null;
  sourceUrl?: string | null;
}

/** Patch the provided fields. Priority stays on setPriority. */
export async function updateTodo(
  db: Queryable,
  id: string,
  input: UpdateTodoInput,
): Promise<Todo | null> {
  const sets: string[] = [];
  const params: unknown[] = [];
  if (input.title !== undefined) {
    params.push(input.title);
    sets.push(`title = $${params.length}`);
  }
  if (input.dueDate !== undefined) {
    params.push(input.dueDate);
    sets.push(`due_date = $${params.length}`);
  }
  if (input.timeOfDay !== undefined) {
    params.push(blankToNull(input.timeOfDay));
    sets.push(`time_of_day = $${params.length}`);
  }
  if (input.snoozedUntil !== undefined) {
    params.push(input.snoozedUntil);
    sets.push(`snoozed_until = $${params.length}`);
  }
  if (input.sourceDetail !== undefined) {
    params.push(blankToNull(input.sourceDetail));
    sets.push(`source_detail = $${params.length}`);
  }
  if (input.sourceUrl !== undefined) {
    params.push(blankToNull(input.sourceUrl));
    sets.push(`source_url = $${params.length}`);
  }
  if (sets.length === 0) return getTodo(db, id);
  params.push(id);
  const { rows } = await db.query<Row>(
    `UPDATE todos SET ${sets.join(", ")}, updated_at = now()
     WHERE id = $${params.length}
     RETURNING ${COLS}`,
    params,
  );
  return rows[0] ? toTodo(rows[0]) : null;
}

/** Assistant ranking. The tap editor does not call this. */
export async function setPriority(
  db: Queryable,
  id: string,
  priority: TodoPriority,
): Promise<Todo | null> {
  const { rows } = await db.query<Row>(
    `UPDATE todos SET priority = $1, updated_at = now()
     WHERE id = $2
     RETURNING ${COLS}`,
    [priority, id],
  );
  return rows[0] ? toTodo(rows[0]) : null;
}

/** Move a todo to a new status (open → done via voice/tap; tap can archive). */
export async function setStatus(
  db: Queryable,
  id: string,
  status: Todo["status"],
): Promise<Todo | null> {
  const { rows } = await db.query<Row>(
    `UPDATE todos SET status = $1, updated_at = now()
     WHERE id = $2
     RETURNING ${COLS}`,
    [status, id],
  );
  return rows[0] ? toTodo(rows[0]) : null;
}

/** Open a done chore on its next due date. One statement, so a partial run cannot leave it open on the old date. */
export async function reopenOn(
  db: Queryable,
  id: string,
  dueDate: string,
): Promise<Todo | null> {
  const { rows } = await db.query<Row>(
    `UPDATE todos SET status = 'open', due_date = $1, updated_at = now()
     WHERE id = $2
     RETURNING ${COLS}`,
    [dueDate, id],
  );
  return rows[0] ? toTodo(rows[0]) : null;
}

export async function deleteTodo(db: Queryable, id: string): Promise<boolean> {
  const { rows } = await db.query<{ id: string }>(
    `DELETE FROM todos WHERE id = $1 RETURNING id`,
    [id],
  );
  return rows.length > 0;
}

export type BillUpsert = "created" | "updated" | "unchanged";

/**
 * File one todo per bill key. A repeat changes the title and due date only
 * while the todo is open, so a done bill is never reopened.
 */
export async function upsertBillTodo(
  db: Queryable,
  bill: { key: string; title: string; dueDate: string },
): Promise<BillUpsert> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO todos (title, due_date, source, source_link)
     VALUES ($1, $2, 'bill', $3)
     ON CONFLICT (source, source_link) WHERE source_link IS NOT NULL DO NOTHING
     RETURNING id`,
    [bill.title, bill.dueDate, bill.key],
  );
  if (rows.length > 0) return "created";
  const { rows: updated } = await db.query<{ id: string }>(
    `UPDATE todos SET title = $1, due_date = $2, updated_at = now()
     WHERE source = 'bill' AND source_link = $3 AND status = 'open'
       AND (title, due_date) IS DISTINCT FROM ($1, $2::date)
     RETURNING id`,
    [bill.title, bill.dueDate, bill.key],
  );
  return updated.length > 0 ? "updated" : "unchanged";
}
