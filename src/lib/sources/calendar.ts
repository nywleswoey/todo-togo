import type { Queryable } from "../db";
import { addSuggestion } from "../suggestions";
import {
  createTodo,
  listBySource,
  updateTodo,
} from "../todos";
import type { Todo } from "../types";
import { addDays } from "../date";

/** An event titled this way is a task. Anything else is an appointment. */
const TASK_TITLE = /^todo:\s*/i;

const TASK_LINK_PREFIX = "gcal:";
const PREP_LINK_PREFIX = "gcal-prep:";

/** Lead time for a timed appointment's prep todo. */
const PREP_LEAD_MINUTES = 60;

export interface CalendarEvent {
  id: string;
  title: string;
  status: "confirmed" | "tentative" | "cancelled";
  /** YYYY-MM-DD in the server timezone, or null when the start cannot be read. */
  date: string | null;
  /** HH:MM in the server timezone. Null for an all-day event. */
  time: string | null;
  /** The signed-in account declined this invite. */
  declined: boolean;
  /** An instance of a repeating event. Prep is not created for these. */
  recurring: boolean;
}

type CalendarRole = "task" | "prep" | "skip";

function isTaskTitle(title: string): boolean {
  return TASK_TITLE.test(title.trim());
}

function taskTitle(title: string): string {
  const stripped = title.trim().replace(TASK_TITLE, "").trim();
  return stripped || title.trim() || "Todo";
}

/**
 * Cancelled events and declined invites are not appointments. A declined
 * invite is skipped so the list does not prep for a meeting the account
 * turned down. A remaining event is a Todo: task or a candidate for prep.
 */
function calendarRole(
  event: Pick<CalendarEvent, "title" | "status" | "declined" | "date">,
): CalendarRole {
  if (event.status === "cancelled" || event.declined || !event.date) return "skip";
  return isTaskTitle(event.title) ? "task" : "prep";
}

/** Prep only for a one-off timed event that has not started, once its slot is within 7 days. */
const PREP_WINDOW_DAYS = 7;

function eventStarted(event: CalendarEvent, today: string, now: string): boolean {
  if (!event.date) return true;
  if (event.date < today) return true;
  return event.date === today && !!event.time && event.time < now;
}

function withinWindow(date: string, today: string): boolean {
  return date >= today && date <= addDays(today, PREP_WINDOW_DAYS);
}

function prepKept(
  event: CalendarEvent,
  today: string,
  now: string,
): boolean {
  if (event.recurring || !event.time || !event.date) return false;
  const slot = prepSlot(event);
  if (!slot?.time) return false;
  if (eventStarted(event, today, now)) return false;
  if (slot.date > addDays(today, PREP_WINDOW_DAYS)) return false;
  return true;
}

/** Repeating Todo: instances wait until they are inside the same 7-day window. */
function repeatingTaskKept(event: CalendarEvent, today: string): boolean {
  if (!event.recurring) return true;
  return !!event.date && withinWindow(event.date, today);
}

interface PrepSlot {
  date: string;
  time: string | null;
}

/** One hour before a timed event. The day before an all-day event, with no time. */
function prepSlot(
  event: Pick<CalendarEvent, "date" | "time">,
): PrepSlot | null {
  if (!event.date) return null;
  if (!event.time) return { date: addDays(event.date, -1), time: null };
  const [hourText, minuteText] = event.time.split(":");
  const minutes = Number(hourText) * 60 + Number(minuteText) - PREP_LEAD_MINUTES;
  if (minutes >= 0) {
    const hour = Math.floor(minutes / 60);
    const minute = minutes % 60;
    return {
      date: event.date,
      time: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
    };
  }
  const previous = 24 * 60 + minutes;
  const hour = Math.floor(previous / 60);
  const minute = previous % 60;
  return {
    date: addDays(event.date, -1),
    time: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
  };
}

/** The event's own date and time, compared with the slot the todo last had from it. */
function eventSlot(date: string, time: string | null): string {
  return `${date} ${time ?? ""}`;
}

async function loadSlots(db: Queryable): Promise<Map<string, string>> {
  const { rows } = await db.query<{ source_link: string; slot: string }>(
    "SELECT source_link, slot FROM calendar_event_slots",
  );
  return new Map(rows.map((row) => [row.source_link, row.slot]));
}

async function saveSlot(db: Queryable, link: string, slot: string): Promise<void> {
  await db.query(
    `INSERT INTO calendar_event_slots (source_link, slot) VALUES ($1, $2)
     ON CONFLICT (source_link) DO UPDATE SET slot = EXCLUDED.slot`,
    [link, slot],
  );
}

/**
 * A todo takes the event's date and time only when the event moved off the
 * slot last seen, so a tap that moved the todo is not undone. A todo with no
 * recorded slot adopts the event's slot and keeps its own date.
 */
async function upsertCalendarTodo(
  db: Queryable,
  byLink: Map<string, Todo>,
  slots: Map<string, string>,
  link: string,
  title: string,
  date: string,
  time: string | null,
): Promise<"created" | "updated"> {
  const slot = eventSlot(date, time);
  const existing = byLink.get(link);
  if (existing) {
    const seen = slots.get(link);
    const eventMoved = seen !== undefined && seen !== slot;
    const patch: { title?: string; dueDate?: string; timeOfDay?: string | null } = {};
    if (existing.title !== title) patch.title = title;
    if (eventMoved) {
      patch.dueDate = date;
      patch.timeOfDay = time;
    }
    if (Object.keys(patch).length > 0) await updateTodo(db, existing.id, patch);
    if (seen !== slot) {
      await saveSlot(db, link, slot);
      slots.set(link, slot);
    }
    return "updated";
  }
  const created = await createTodo(db, {
    title,
    dueDate: date,
    timeOfDay: time,
    source: "calendar",
    sourceLink: link,
  });
  byLink.set(link, created);
  await saveSlot(db, link, slot);
  slots.set(link, slot);
  return "created";
}

async function suggestStale(
  db: Queryable,
  byLink: Map<string, Todo>,
  link: string,
  keep: boolean,
): Promise<void> {
  if (keep) return;
  const existing = byLink.get(link);
  if (!existing || existing.status !== "open") return;
  await addSuggestion(db, { todoId: existing.id, kind: "delete" });
}

export interface CalendarSyncResult {
  tasks: number;
  preps: number;
}

export async function syncCalendar(
  db: Queryable,
  events: CalendarEvent[],
  clock: { today: string; now: string },
): Promise<CalendarSyncResult> {
  const byLink = new Map<string, Todo>();
  for (const todo of await listBySource(db, "calendar")) {
    if (todo.sourceLink) byLink.set(todo.sourceLink, todo);
  }
  const slots = await loadSlots(db);
  let tasks = 0;
  let preps = 0;
  for (const event of events) {
    const role = calendarRole(event);
    const keepPrep = role === "prep" && prepKept(event, clock.today, clock.now);
    const taskLink = `${TASK_LINK_PREFIX}${event.id}`;
    const prepLink = `${PREP_LINK_PREFIX}${event.id}`;
    await suggestStale(db, byLink, taskLink, role === "task");
    await suggestStale(db, byLink, prepLink, keepPrep);
    if (role === "skip" || !event.date) continue;
    if (role === "task") {
      if (!repeatingTaskKept(event, clock.today) && !byLink.has(taskLink)) continue;
      const outcome = await upsertCalendarTodo(
        db,
        byLink,
        slots,
        taskLink,
        taskTitle(event.title),
        event.date,
        event.time,
      );
      if (outcome === "created") tasks += 1;
      continue;
    }
    if (!keepPrep) continue;
    const slot = prepSlot(event);
    if (!slot) continue;
    const title = `Prep: ${event.title.trim() || "event"}`;
    const outcome = await upsertCalendarTodo(
      db,
      byLink,
      slots,
      prepLink,
      title,
      slot.date,
      slot.time,
    );
    if (outcome === "created") preps += 1;
  }
  return { tasks, preps };
}
