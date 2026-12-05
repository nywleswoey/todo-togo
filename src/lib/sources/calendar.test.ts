import { afterEach, expect, test } from "vitest";
import { findBySourceLink, listBySource } from "@/lib/todos";
import { makeTestDb, resetDb } from "../../../test/db";
import { syncCalendar, type CalendarEvent } from "./calendar";
import { googleAuthorizeUrl, listPrimaryEvents } from "./google-calendar";

/**
 * Intent: the task goal. An event titled Todo: becomes a linked todo and
 * moving it moves the todo. Every other event only gets a prep todo. The
 * calendar is read with GET and the authorize URL names no account.
 */

afterEach(() => resetDb());

function event(partial: Partial<CalendarEvent> & Pick<CalendarEvent, "id" | "title">): CalendarEvent {
  return {
    status: "confirmed",
    date: "2026-12-08",
    time: "15:00",
    declined: false,
    ...partial,
  };
}

test("Todo: events link and move, and other events only get a prep todo", async () => {
  const db = await makeTestDb();
  const first = await syncCalendar(db, [
    event({ id: "task-1", title: "Todo: buy milk", date: "2026-12-06", time: "09:30" }),
    event({ id: "appt-1", title: "Dentist", date: "2026-12-08", time: "15:00" }),
    event({ id: "gone", title: "Flight", status: "cancelled" }),
    event({ id: "word", title: "Todo list review", date: "2026-12-09", time: "11:00" }),
    event({ id: "no", title: "Standup", declined: true }),
  ]);
  expect(first).toEqual({ tasks: 1, preps: 2 });

  expect(await findBySourceLink(db, "calendar", "gcal:task-1")).toMatchObject({
    title: "buy milk",
    dueDate: "2026-12-06",
    timeOfDay: "09:30",
    source: "calendar",
  });
  expect(await findBySourceLink(db, "calendar", "gcal-prep:task-1")).toBeNull();
  expect(await findBySourceLink(db, "calendar", "gcal-prep:appt-1")).toMatchObject({
    title: "Prep: Dentist",
    dueDate: "2026-12-08",
    timeOfDay: "14:00",
  });
  expect(await findBySourceLink(db, "calendar", "gcal:appt-1")).toBeNull();
  expect(await findBySourceLink(db, "calendar", "gcal:gone")).toBeNull();
  expect(await findBySourceLink(db, "calendar", "gcal-prep:gone")).toBeNull();
  expect(await findBySourceLink(db, "calendar", "gcal:word")).toBeNull();
  expect(await findBySourceLink(db, "calendar", "gcal-prep:word")).toMatchObject({
    title: "Prep: Todo list review",
  });
  expect(await findBySourceLink(db, "calendar", "gcal-prep:no")).toBeNull();

  const moved = await syncCalendar(db, [
    event({ id: "task-1", title: "Todo: buy oat milk", date: "2026-12-07", time: "11:00" }),
    event({ id: "appt-1", title: "Dentist", date: "2026-12-10", time: "00:30" }),
  ]);
  expect(moved).toEqual({ tasks: 0, preps: 0 });
  expect(await listBySource(db, "calendar")).toHaveLength(3);
  expect(await findBySourceLink(db, "calendar", "gcal:task-1")).toMatchObject({
    title: "buy oat milk",
    dueDate: "2026-12-07",
    timeOfDay: "11:00",
  });
  expect(await findBySourceLink(db, "calendar", "gcal-prep:appt-1")).toMatchObject({
    dueDate: "2026-12-09",
    timeOfDay: "23:30",
  });
});

test("calendar list uses GET only, and the authorize URL has no account", async () => {
  const calls: { method: string; url: string }[] = [];
  const fetchImpl: typeof fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ method: init?.method ?? "GET", url });
    return Promise.resolve(new Response(
      JSON.stringify({
        items: [
          {
            id: "evt-1",
            status: "confirmed",
            summary: "Todo: buy milk",
            start: { dateTime: "2026-12-06T09:30:00+08:00" },
          },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    ));
  };

  const events = await listPrimaryEvents(
    fetchImpl,
    "access-token",
    {
      timeMin: "2026-12-04T16:00:00.000Z",
      timeMax: "2027-03-04T16:00:00.000Z",
    },
    "Asia/Singapore",
  );
  expect(calls).toEqual([
    {
      method: "GET",
      url: "https://www.googleapis.com/calendar/v3/calendars/primary/events?singleEvents=true&showDeleted=true&maxResults=250&timeMin=2026-12-04T16%3A00%3A00.000Z&timeMax=2027-03-04T16%3A00%3A00.000Z",
    },
  ]);
  expect(events).toEqual([
    {
      id: "evt-1",
      title: "Todo: buy milk",
      status: "confirmed",
      date: "2026-12-06",
      time: "09:30",
      declined: false,
    },
  ]);

  const authorize = googleAuthorizeUrl({
    clientId: "client-id.apps.googleusercontent.com",
    redirectUri: "https://todo-togo.vercel.app/api/calendar/callback",
    state: "state-1",
  });
  const params = new URL(authorize).searchParams;
  expect(params.get("login_hint")).toBeNull();
  expect(params.has("login_hint")).toBe(false);
  expect(authorize).not.toContain("@");
  expect(params.get("scope")).toBe("https://www.googleapis.com/auth/calendar.readonly");
  expect(params.get("access_type")).toBe("offline");
});
