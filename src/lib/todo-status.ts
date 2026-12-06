import "server-only";
import { getInboxDb, type Queryable } from "./db";
import { dedupeKeyFromLink, writeGroupedDone, writeGroupedUndo } from "./sources/inbox";
import { getTodo, setStatus } from "./todos";
import type { Todo, TodoStatus } from "./types";

/** A status change that did not happen. `httpStatus` is what a route answers. */
export class StatusChangeError extends Error {
  constructor(
    message: string,
    readonly httpStatus: number,
  ) {
    super(message);
  }
}

/**
 * Move a todo to a status. An email-linked todo writes inbox-zero first, so
 * Done closes both and a failed write leaves the todo as it was. Every place
 * where a person marks a todo done or reopens it goes through here, or the
 * next sync reopens the todo from the email that stayed open. The email sync
 * calls setStatus directly because it follows inbox-zero rather than writing
 * to it.
 */
export async function changeTodoStatus(
  db: Queryable,
  id: string,
  status: TodoStatus,
): Promise<Todo | null> {
  const current = status === "done" || status === "open" ? await getTodo(db, id) : null;
  const dedupeKey = current?.sourceLink ? dedupeKeyFromLink(current.sourceLink) : null;
  const reopening = status === "open" && current?.status === "done";
  if (current?.source === "email" && dedupeKey && (status === "done" || reopening)) {
    const inbox = getInboxDb();
    if (!inbox) throw new StatusChangeError("inbox-zero is not connected", 503);
    try {
      if (status === "done") await writeGroupedDone(inbox, dedupeKey);
      else await writeGroupedUndo(inbox, dedupeKey);
    } catch (err) {
      console.error(
        "[todos] inbox-zero status write failed:",
        err instanceof Error ? err.message : "unknown",
      );
      throw new StatusChangeError(
        status === "done" ? "could not close the email" : "could not restore the email",
        502,
      );
    }
  }
  return setStatus(db, id, status);
}
