import { config } from "../config";
import { getDb, getInboxDb } from "../db";
import { nowInTz, todayInTz } from "../date";
import type { CalendarEvent } from "./calendar";
import { syncCalendar } from "./calendar";
import { syncChores } from "./chores";
import { getCalendarGrant } from "./grant";
import { listPrimaryEvents, refreshAccessToken } from "./google-calendar";
import { syncEmail } from "./inbox";
import { addDays, startOfZonedDay } from "./recurrence";
import { saveLastSyncError } from "./sync-state";

export interface SyncCounts {
  email: { created: number; closed: number; reopened: number } | null;
  chores: { reopened: number };
  calendar: { tasks: number; preps: number } | null;
  errors: string[];
}

let todayOverride: string | null = null;
let eventsOverride: CalendarEvent[] | undefined;

/** Tests pin the clock and the calendar list. */
export function __setSyncOverrides(input: {
  today?: string | null;
  events?: CalendarEvent[];
}): void {
  if ("today" in input) todayOverride = input.today ?? null;
  if ("events" in input) eventsOverride = input.events;
}

export function clearSyncOverrides(): void {
  todayOverride = null;
  eventsOverride = undefined;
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
  const now = nowInTz(tz);
  if (eventsOverride) {
    calendar = await syncCalendar(db, eventsOverride, { today, now });
  } else {
    const grant = await getCalendarGrant(db);
    const clientId = config.googleClientId;
    const clientSecret = config.googleClientSecret;
    if (grant && clientId && clientSecret) {
      try {
        const accessToken = await refreshAccessToken(fetch, {
          clientId,
          clientSecret,
          refreshToken: grant.refreshToken,
        });
        const timeMin = startOfZonedDay(addDays(today, -1), tz);
        const timeMax = startOfZonedDay(addDays(today, 90), tz);
        const events = await listPrimaryEvents(
          fetch,
          accessToken,
          { timeMin, timeMax },
          tz,
        );
        calendar = await syncCalendar(db, events, { today, now });
      } catch (err) {
        errors.push(err instanceof Error ? err.message : "calendar sync failed");
      }
    }
  }

  await saveLastSyncError(db, errors);
  return { email, chores, calendar, errors };
}
