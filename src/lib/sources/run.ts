import { config } from "../config";
import { getDb, getInboxDb } from "../db";
import { todayInTz } from "../date";
import type { CalendarEvent } from "./calendar";
import { syncCalendar } from "./calendar";
import { syncChores } from "./chores";
import { getCalendarGrant } from "./grant";
import { listPrimaryEvents, refreshAccessToken } from "./google-calendar";
import { syncEmail } from "./inbox";
import { addDays, startOfZonedDay } from "./recurrence";

export interface SyncCounts {
  email: { created: number; closed: number; reopened: number } | null;
  chores: { reopened: number };
  calendar: { tasks: number; preps: number } | null;
  errors: string[];
}

let todayOverride: string | null = null;
let eventsOverride: CalendarEvent[] | null | undefined;
let fetchOverride: typeof fetch | null = null;

/** Tests pin the clock and the calendar list. Null clears the override. */
export function __setSyncOverrides(input: {
  today?: string | null;
  events?: CalendarEvent[] | null;
  fetchImpl?: typeof fetch | null;
}): void {
  if ("today" in input) todayOverride = input.today ?? null;
  if ("events" in input) eventsOverride = input.events;
  if ("fetchImpl" in input) fetchOverride = input.fetchImpl ?? null;
}

export function clearSyncOverrides(): void {
  todayOverride = null;
  eventsOverride = undefined;
  fetchOverride = null;
}

export async function runScheduledSync(): Promise<SyncCounts> {
  const db = getDb();
  const tz = config.serverTz;
  const today = todayOverride ?? todayInTz(tz);
  const errors: string[] = [];

  let email: SyncCounts["email"] = null;
  const inbox = getInboxDb();
  if (inbox) {
    try {
      email = await syncEmail(db, inbox, new Date());
    } catch (err) {
      errors.push(err instanceof Error ? err.message : "email sync failed");
    }
  }

  const chores = await syncChores(db, today);

  let calendar: SyncCounts["calendar"] = null;
  if (eventsOverride !== undefined) {
    if (eventsOverride) {
      calendar = await syncCalendar(db, eventsOverride);
    }
  } else {
    const grant = await getCalendarGrant(db);
    const clientId = config.googleClientId;
    const clientSecret = config.googleClientSecret;
    if (grant && clientId && clientSecret) {
      try {
        const fetchImpl = fetchOverride ?? fetch;
        const accessToken = await refreshAccessToken(fetchImpl, {
          clientId,
          clientSecret,
          refreshToken: grant.refreshToken,
        });
        const timeMin = startOfZonedDay(addDays(today, -1), tz);
        const timeMax = startOfZonedDay(addDays(today, 90), tz);
        const events = await listPrimaryEvents(
          fetchImpl,
          accessToken,
          { timeMin, timeMax },
          tz,
        );
        calendar = await syncCalendar(db, events);
      } catch (err) {
        errors.push(err instanceof Error ? err.message : "calendar sync failed");
      }
    }
  }

  return { email, chores, calendar, errors };
}
