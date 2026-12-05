import type { Queryable } from "../db";
import { listBySource, reopenOn } from "../todos";
import { firstStrictlyAfter } from "./recurrence";

export interface ChoreSyncResult {
  reopened: number;
}

/**
 * A done chore stays done until the next date on its schedule, then opens
 * again on that date. An open chore is left alone, even if it is overdue.
 */
export async function syncChores(
  db: Queryable,
  today: string,
): Promise<ChoreSyncResult> {
  const chores = await listBySource(db, "chore");
  let reopened = 0;
  for (const chore of chores) {
    if (chore.status !== "done" || !chore.recurrence || !chore.dueDate) continue;
    const next = firstStrictlyAfter(chore.recurrence, chore.dueDate);
    if (next > today) continue;
    await reopenOn(db, chore.id, next);
    reopened += 1;
  }
  return { reopened };
}
