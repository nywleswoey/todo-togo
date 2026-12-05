import type { Queryable } from "../db";
import {
  createTodo,
  findBySourceLink,
  updateTodo,
} from "../todos";
import { addDays } from "./recurrence";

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
 * turned down. Every remaining event is either a Todo: task or a prep todo.
 */
function calendarRole(
  event: Pick<CalendarEvent, "title" | "status" | "declined" | "date">,
): CalendarRole {
  if (event.status === "cancelled" || event.declined || !event.date) return "skip";
  return isTaskTitle(event.title) ? "task" : "prep";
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

async function upsertCalendarTodo(
  db: Queryable,
  link: string,
  title: string,
  date: string,
  time: string | null,
): Promise<"created" | "updated"> {
  const existing = await findBySourceLink(db, "calendar", link);
  if (existing) {
    await updateTodo(db, existing.id, {
      title,
      dueDate: date,
      timeOfDay: time,
    });
    return "updated";
  }
  await createTodo(db, {
    title,
    dueDate: date,
    timeOfDay: time,
    source: "calendar",
    sourceLink: link,
  });
  return "created";
}

export interface CalendarSyncResult {
  tasks: number;
  preps: number;
}

export async function syncCalendar(
  db: Queryable,
  events: CalendarEvent[],
): Promise<CalendarSyncResult> {
  let tasks = 0;
  let preps = 0;
  for (const event of events) {
    const role = calendarRole(event);
    if (role === "skip" || !event.date) continue;
    if (role === "task") {
      const outcome = await upsertCalendarTodo(
        db,
        `${TASK_LINK_PREFIX}${event.id}`,
        taskTitle(event.title),
        event.date,
        event.time,
      );
      if (outcome === "created") tasks += 1;
      continue;
    }
    const slot = prepSlot(event);
    if (!slot) continue;
    const title = `Prep: ${event.title.trim() || "event"}`;
    const outcome = await upsertCalendarTodo(
      db,
      `${PREP_LINK_PREFIX}${event.id}`,
      title,
      slot.date,
      slot.time,
    );
    if (outcome === "created") preps += 1;
  }
  return { tasks, preps };
}
