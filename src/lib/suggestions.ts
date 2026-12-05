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
): Promise<Suggestion> {
  // DO UPDATE, not DO NOTHING: DO NOTHING returns no row, so the caller
  // would not get the proposal already waiting.
  const { rows } = await db.query<Row>(
    `INSERT INTO suggestions (todo_id, kind)
     VALUES ($1, $2)
     ON CONFLICT (todo_id, kind) DO UPDATE SET kind = EXCLUDED.kind
     RETURNING ${COLS}`,
    [input.todoId, input.kind],
  );
  return toSuggestion(rows[0]);
}

/** Proposals still awaiting a tap, oldest first. */
export async function listSuggestions(db: Queryable): Promise<Suggestion[]> {
  const { rows } = await db.query<Row>(
    `SELECT ${COLS} FROM suggestions ORDER BY created_at ASC, id ASC`,
  );
  return rows.map(toSuggestion);
}
