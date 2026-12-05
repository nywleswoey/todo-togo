import type { Queryable } from "../db";

function publicError(message: string): string {
  if (/:\/\/|password|secret/i.test(message)) return "sync failed";
  return message.slice(0, 160);
}

/** The last scheduled sync's error, or null after a clean run. */
export async function getLastSyncError(db: Queryable): Promise<string | null> {
  const { rows } = await db.query<{ last_error: string | null }>(
    `SELECT last_error FROM sync_state WHERE id = 1`,
  );
  return rows[0]?.last_error ?? null;
}

export async function saveLastSyncError(
  db: Queryable,
  errors: string[],
): Promise<void> {
  const lastError =
    errors.length === 0 ? null : errors.map(publicError).join(". ");
  await db.query(
    `INSERT INTO sync_state (id, last_error) VALUES (1, $1)
     ON CONFLICT (id) DO UPDATE SET last_error = EXCLUDED.last_error`,
    [lastError],
  );
}
