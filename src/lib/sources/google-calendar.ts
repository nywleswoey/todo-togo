import type { CalendarEvent } from "./calendar";

const LIST_URL = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
const CALENDAR_URL = "https://www.googleapis.com/calendar/v3/calendars/primary";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const READONLY_SCOPE = "https://www.googleapis.com/auth/calendar.readonly";

/**
 * Calendar access is read-only. This module issues GET for events and POST
 * only to Google's token endpoint, which exchanges a refresh token and does
 * not change the calendar. There is no insert, update or delete call.
 */

export function googleAuthorizeUrl(input: {
  clientId: string;
  redirectUri: string;
  state: string;
}): string {
  const url = new URL(AUTHORIZE_URL);
  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", READONLY_SCOPE);
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("state", input.state);
  return url.toString();
}

interface GoogleDate {
  dateTime?: string;
  date?: string;
}

interface GoogleAttendee {
  self?: boolean;
  responseStatus?: string;
}

interface GoogleEvent {
  id?: string;
  status?: string;
  summary?: string;
  start?: GoogleDate;
  attendees?: GoogleAttendee[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function zonedParts(
  instant: Date,
  timeZone: string,
): { date: string; time: string } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(instant);
  const get = (type: string) =>
    parts.find((part) => part.type === type)?.value ?? "";
  const hour = get("hour") === "24" ? "00" : get("hour").padStart(2, "0");
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    time: `${hour}:${get("minute").padStart(2, "0")}`,
  };
}

function parseGoogleEvent(
  raw: unknown,
  timeZone: string,
): CalendarEvent | null {
  if (!isRecord(raw) || typeof raw.id !== "string" || !raw.id) return null;
  const id = raw.id;
  const event = raw as GoogleEvent;
  const status =
    event.status === "cancelled" || event.status === "tentative"
      ? event.status
      : "confirmed";
  let date: string | null = null;
  let time: string | null = null;
  if (event.start?.dateTime) {
    const instant = new Date(event.start.dateTime);
    if (!Number.isNaN(instant.getTime())) {
      const zoned = zonedParts(instant, timeZone);
      date = zoned.date;
      time = zoned.time;
    }
  } else if (event.start?.date && /^\d{4}-\d{2}-\d{2}$/.test(event.start.date)) {
    date = event.start.date;
  }
  const declined = (event.attendees ?? []).some(
    (attendee) => attendee.self === true && attendee.responseStatus === "declined",
  );
  const recurringId = raw.recurringEventId;
  return {
    id,
    title: typeof event.summary === "string" ? event.summary : "",
    status,
    date,
    time,
    declined,
    recurring: typeof recurringId === "string" && recurringId.length > 0,
  };
}

export interface EventRange {
  timeMin: string;
  timeMax: string;
}

/** Lists the primary calendar. The request method is fixed to GET. */
export async function listPrimaryEvents(
  fetchImpl: typeof fetch,
  accessToken: string,
  range: EventRange,
  timeZone: string,
): Promise<CalendarEvent[]> {
  const events: CalendarEvent[] = [];
  let pageToken: string | null = null;
  for (let page = 0; page < 10; page++) {
    const url = new URL(LIST_URL);
    url.searchParams.set("singleEvents", "true");
    url.searchParams.set("showDeleted", "true");
    url.searchParams.set("maxResults", "250");
    url.searchParams.set("timeMin", range.timeMin);
    url.searchParams.set("timeMax", range.timeMax);
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    const response = await calendarGet(fetchImpl, url.toString(), accessToken);
    if (!response.ok) {
      throw new Error(`Calendar list failed (${response.status})`);
    }
    const body: unknown = await response.json();
    const items = isRecord(body) && Array.isArray(body.items) ? body.items : [];
    for (const item of items) {
      const parsed = parseGoogleEvent(item, timeZone);
      if (parsed) events.push(parsed);
    }
    pageToken =
      isRecord(body) && typeof body.nextPageToken === "string"
        ? body.nextPageToken
        : null;
    if (!pageToken) break;
  }
  return events;
}

async function calendarGet(
  fetchImpl: typeof fetch,
  url: string,
  accessToken: string,
): Promise<Response> {
  return fetchImpl(url, {
    method: "GET",
    headers: { authorization: `Bearer ${accessToken}` },
  });
}

export async function refreshAccessToken(
  fetchImpl: typeof fetch,
  input: { clientId: string; clientSecret: string; refreshToken: string },
): Promise<string> {
  const body = new URLSearchParams({
    client_id: input.clientId,
    client_secret: input.clientSecret,
    refresh_token: input.refreshToken,
    grant_type: "refresh_token",
  });
  const response = await fetchImpl(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!response.ok) {
    throw new Error(`Calendar token refresh failed (${response.status})`);
  }
  const json: unknown = await response.json();
  if (!isRecord(json) || typeof json.access_token !== "string") {
    throw new Error("Calendar token refresh returned no access token");
  }
  return json.access_token;
}

export async function exchangeAuthCode(
  fetchImpl: typeof fetch,
  input: {
    clientId: string;
    clientSecret: string;
    code: string;
    redirectUri: string;
  },
): Promise<{ refreshToken: string; accessToken: string }> {
  const body = new URLSearchParams({
    client_id: input.clientId,
    client_secret: input.clientSecret,
    code: input.code,
    redirect_uri: input.redirectUri,
    grant_type: "authorization_code",
  });
  const response = await fetchImpl(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!response.ok) {
    throw new Error(`Calendar sign-in failed (${response.status})`);
  }
  const json: unknown = await response.json();
  if (
    !isRecord(json) ||
    typeof json.refresh_token !== "string" ||
    typeof json.access_token !== "string"
  ) {
    throw new Error("Calendar sign-in returned no refresh token");
  }
  return { refreshToken: json.refresh_token, accessToken: json.access_token };
}

/** The primary calendar's id is the account that signed in. */
export async function primaryCalendarEmail(
  fetchImpl: typeof fetch,
  accessToken: string,
): Promise<string | null> {
  const response = await calendarGet(fetchImpl, CALENDAR_URL, accessToken);
  if (!response.ok) return null;
  const json: unknown = await response.json();
  if (!isRecord(json) || typeof json.id !== "string") return null;
  return json.id;
}

