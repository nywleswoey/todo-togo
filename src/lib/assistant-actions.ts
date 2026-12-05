import "server-only";
import { addDays, addMinutes } from "./date";
import type { Queryable } from "./db";
import { getSuggestion, removeSuggestion } from "./suggestions";
import { deleteTodo, getTodo, setStatus, updateTodo } from "./todos";
import type { Todo } from "./types";

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Snooze is a tap. A timed todo moves one hour later, rolling the date at
 * midnight. An untimed todo stays hidden until the next day, which is all the
 * date-only snooze column can say.
 */
export async function snoozeTodo(
  db: Queryable,
  id: string,
  today: string,
): Promise<Todo | null> {
  const todo = await getTodo(db, id);
  if (!todo || todo.status !== "open") return todo;
  if (todo.timeOfDay && TIME.test(todo.timeOfDay)) {
    const next = addMinutes(todo.dueDate ?? today, todo.timeOfDay, 60);
    return updateTodo(db, id, {
      dueDate: next.date,
      timeOfDay: next.time,
      snoozedUntil: null,
    });
  }
  return updateTodo(db, id, { snoozedUntil: addDays(today, 1) });
}

/** One tap on Tomorrow. An overdue date moves to the day after today, not the day after itself. */
export async function moveTodoToTomorrow(
  db: Queryable,
  id: string,
  today: string,
): Promise<Todo | null> {
  const todo = await getTodo(db, id);
  if (!todo || todo.status !== "open") return todo;
  const base = todo.dueDate && todo.dueDate >= today ? todo.dueDate : today;
  return updateTodo(db, id, {
    dueDate: addDays(base, 1),
    snoozedUntil: null,
  });
}

/** Done on a nudge. A second tap stays done and does not delete the row. */
export async function markTodoDone(db: Queryable, id: string): Promise<Todo | null> {
  const todo = await getTodo(db, id);
  if (!todo) return null;
  if (todo.status === "done") return todo;
  return setStatus(db, id, "done");
}

/**
 * A proposal applies only on this tap. Complete marks done. Delete removes the
 * row. The proposal is removed either way so it cannot apply twice.
 */
export async function acceptSuggestion(
  db: Queryable,
  suggestionId: string,
): Promise<Todo | null> {
  const suggestion = await getSuggestion(db, suggestionId);
  if (!suggestion) return null;
  const todo =
    suggestion.kind === "complete"
      ? await setStatus(db, suggestion.todoId, "done")
      : null;
  if (suggestion.kind === "delete") {
    await deleteTodo(db, suggestion.todoId);
  }
  await removeSuggestion(db, suggestion.id);
  return todo ?? (await getTodo(db, suggestion.todoId));
}
