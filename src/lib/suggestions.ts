import "server-only";
import type { Queryable } from "./db";
import type { Suggestion, SuggestionKind } from "./types";

const COLS = `
  id,
  todo_id,
  kind,
  created_at::text AS created_at
`;

interface Row {
  id: string;
  todo_id: string;
  kind: SuggestionKind;
  created_at: string;
}

function toSuggestion(row: Row): Suggestion {
  return {
    id: row.id,
    todoId: row.todo_id,
    kind: row.kind,
    createdAt: row.created_at,
  };
}

/** Store a proposal awaiting a tap. Repeating the same proposal keeps one row. */
export async function addSuggestion(
  db: Queryable,
  input: { todoId: string; kind: SuggestionKind },
): Promise<Suggestion | null> {
  // DO UPDATE returns the proposal already waiting. The WHERE leaves a
  // declined row declined, and then no row comes back.
  const { rows } = await db.query<Row>(
    `INSERT INTO suggestions (todo_id, kind)
     VALUES ($1, $2)
     ON CONFLICT (todo_id, kind) DO UPDATE SET kind = EXCLUDED.kind
     WHERE suggestions.declined = false
     RETURNING ${COLS}`,
    [input.todoId, input.kind],
  );
  return rows[0] ? toSuggestion(rows[0]) : null;
}

/** Proposals still awaiting a tap, oldest first. */
export async function listSuggestions(db: Queryable): Promise<Suggestion[]> {
  const { rows } = await db.query<Row>(
    `SELECT ${COLS} FROM suggestions WHERE declined = false ORDER BY created_at ASC, id ASC`,
  );
  return rows.map(toSuggestion);
}

export async function getSuggestion(
  db: Queryable,
  id: string,
): Promise<Suggestion | null> {
  const { rows } = await db.query<Row>(
    `SELECT ${COLS} FROM suggestions WHERE id = $1`,
    [id],
  );
  return rows[0] ? toSuggestion(rows[0]) : null;
}

export async function removeSuggestion(db: Queryable, id: string): Promise<void> {
  await db.query(`DELETE FROM suggestions WHERE id = $1`, [id]);
}

/** Keep the proposal row so a later pass does not ask again. */
export async function declineSuggestion(
  db: Queryable,
  id: string,
): Promise<boolean> {
  const { rows } = await db.query<{ id: string }>(
    `UPDATE suggestions SET declined = true WHERE id = $1 RETURNING id`,
    [id],
  );
  return rows.length > 0;
}
