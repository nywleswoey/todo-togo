import "server-only";
import type { PlanPatch } from "./assistant-plan";
import type { Queryable } from "./db";
import type { AssistantDeliveryKind, Todo } from "./types";

export async function applyPatches(db: Queryable, patches: PlanPatch[]): Promise<void> {
  for (const patch of patches) {
    const sets: string[] = [];
    const params: unknown[] = [];
    const add = (column: string, value: unknown) => {
      params.push(value);
      sets.push(`${column} = $${params.length}`);
    };
    if (patch.status) add("status", patch.status);
    if (patch.priority) add("priority", patch.priority);
    if (patch.dueDate !== undefined) add("due_date", patch.dueDate);
    if (patch.timeOfDay !== undefined) add("time_of_day", patch.timeOfDay);
    if (patch.snoozedUntil !== undefined) add("snoozed_until", patch.snoozedUntil);
    if (sets.length === 0) continue;
    params.push(patch.id);
    await db.query(
      `UPDATE todos SET ${sets.join(", ")}, updated_at = now() WHERE id = $${params.length}`,
      params,
    );
  }
}

export async function replacePicks(
  db: Queryable,
  day: string,
  ids: string[],
): Promise<void> {
  await db.query(`DELETE FROM assistant_picks WHERE day = $1`, [day]);
  for (let index = 0; index < ids.length; index++) {
    await db.query(
      `INSERT INTO assistant_picks (day, todo_id, position)
       VALUES ($1, $2, $3)
       ON CONFLICT (day, todo_id) DO NOTHING`,
      [day, ids[index], index + 1],
    );
  }
}

export interface PickOutcome {
  todoId: string;
  title: string | null;
  status: Todo["status"] | null;
  position: number;
}

export async function listPickOutcomes(
  db: Queryable,
  day: string,
): Promise<PickOutcome[]> {
  const { rows } = await db.query<{
    todo_id: string;
    title: string | null;
    status: Todo["status"] | null;
    position: number;
  }>(
    `SELECT p.todo_id, t.title, t.status, p.position
     FROM assistant_picks p
     LEFT JOIN todos t ON t.id = p.todo_id
     WHERE p.day = $1
     ORDER BY p.position ASC`,
    [day],
  );
  return rows.map((row) => ({
    todoId: row.todo_id,
    title: row.title,
    status: row.status,
    position: row.position,
  }));
}

/** True when this tick owns the send. A repeat insert sends nothing. */
export async function claimDelivery(
  db: Queryable,
  runKey: string,
  kind: AssistantDeliveryKind,
): Promise<boolean> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO assistant_deliveries (run_key, kind)
     VALUES ($1, $2)
     ON CONFLICT (run_key) DO NOTHING
     RETURNING id`,
    [runKey, kind],
  );
  return rows.length > 0;
}

/** Drop a claim when the send failed, so the next tick can try again. */
export async function releaseDelivery(db: Queryable, runKey: string): Promise<void> {
  await db.query(`DELETE FROM assistant_deliveries WHERE run_key = $1`, [runKey]);
}
