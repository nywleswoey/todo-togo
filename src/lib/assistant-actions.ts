import "server-only";
import { addDays, addMinutes } from "./date";
import type { Queryable } from "./db";
import { removePick } from "./assistant-store";
import { getSuggestion, removeSuggestion } from "./suggestions";
import { changeTodoStatus } from "./todo-status";
import { deleteTodo, getTodo, updateTodo, type UpdateTodoInput } from "./todos";
import type { Todo } from "./types";

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Snooze is a tap. A todo due after today keeps its date and time and stays
 * hidden until tomorrow. A timed todo due today or earlier moves one hour
 * after the later of now and its own time, so a late tap does not land in
 * the past. An untimed todo stays hidden until the next day.
 */
export async function snoozeTodo(
  db: Queryable,
  id: string,
  today: string,
  nowTime: string,
): Promise<Todo | null> {
  const todo = await getTodo(db, id);
  if (!todo || todo.status !== "open") return todo;
  if (todo.dueDate && todo.dueDate > today) {
    return putOffToday(db, id, today, { snoozedUntil: addDays(today, 1) });
  }
  if (todo.timeOfDay && TIME.test(todo.timeOfDay) && TIME.test(nowTime)) {
    const base = todo.timeOfDay > nowTime ? todo.timeOfDay : nowTime;
    const next = addMinutes(today, base, 60);
    const fields = {
      dueDate: next.date,
      timeOfDay: next.time,
      snoozedUntil: null,
    };
    if (next.date > today) return putOffToday(db, id, today, fields);
    return updateTodo(db, id, fields);
  }
  return putOffToday(db, id, today, { snoozedUntil: addDays(today, 1) });
}

/**
 * One tap on Tomorrow. A date after today stays; only today's pick is dropped.
 * An overdue date moves to the day after today, not the day after itself.
 */
export async function moveTodoToTomorrow(
  db: Queryable,
  id: string,
  today: string,
): Promise<Todo | null> {
  const todo = await getTodo(db, id);
  if (!todo || todo.status !== "open") return todo;
  if (todo.dueDate && todo.dueDate > today) {
    return putOffToday(db, id, today, {});
  }
  return putOffToday(db, id, today, {
    dueDate: addDays(today, 1),
    snoozedUntil: null,
  });
}

/** A todo put off until tomorrow leaves today's picks, so the check-in does not ask again. */
async function putOffToday(
  db: Queryable,
  id: string,
  today: string,
  fields: UpdateTodoInput,
): Promise<Todo | null> {
  const updated = await updateTodo(db, id, fields);
  await removePick(db, today, id);
  return updated;
}

/**
 * A proposal applies only on this tap. Complete marks done. Delete removes the
 * row. The proposal is removed either way so it cannot apply twice. A failed
 * inbox-zero write throws and keeps the proposal open for another tap.
 */
export async function acceptSuggestion(
  db: Queryable,
  suggestionId: string,
): Promise<Todo | null> {
  const suggestion = await getSuggestion(db, suggestionId);
  if (!suggestion) return null;
  const todo =
    suggestion.kind === "complete"
      ? await changeTodoStatus(db, suggestion.todoId, "done")
      : null;
  if (suggestion.kind === "delete") {
    await deleteTodo(db, suggestion.todoId);
  }
  await removeSuggestion(db, suggestion.id);
  return todo ?? (await getTodo(db, suggestion.todoId));
}
