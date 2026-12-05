import { afterEach, expect, test } from "vitest";
import { listSuggestions } from "@/lib/suggestions";
import { moveTodoToTomorrow, snoozeTodo } from "@/lib/assistant-actions";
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

const CLOCK = { today: "2026-12-05", now: "08:00" };

function event(partial: Partial<CalendarEvent> & Pick<CalendarEvent, "id" | "title">): CalendarEvent {
  return {
    status: "confirmed",
    date: "2026-12-08",
    time: "15:00",
    declined: false,
    recurring: false,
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
  ], CLOCK);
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
  ], CLOCK);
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

test("Tomorrow and Snooze on a calendar task stick until its event moves", async () => {
  const db = await makeTestDb();
  const task = event({ id: "task-1", title: "Todo: buy milk", date: "2026-12-05", time: "09:30" });
  await syncCalendar(db, [task], CLOCK);
  const todo = await findBySourceLink(db, "calendar", "gcal:task-1");
  if (!todo) throw new Error("calendar todo was not created");

  await snoozeTodo(db, todo.id, "2026-12-05", "10:00");
  await syncCalendar(db, [task], CLOCK);
  expect(await findBySourceLink(db, "calendar", "gcal:task-1")).toMatchObject({
    dueDate: "2026-12-05",
    timeOfDay: "11:00",
  });

  await moveTodoToTomorrow(db, todo.id, "2026-12-05");
  await syncCalendar(db, [task], CLOCK);
  expect(await findBySourceLink(db, "calendar", "gcal:task-1")).toMatchObject({
    dueDate: "2026-12-06",
  });

  await syncCalendar(db, [{ ...task, date: "2026-12-07", time: "13:00" }], CLOCK);
  expect(await findBySourceLink(db, "calendar", "gcal:task-1")).toMatchObject({
    dueDate: "2026-12-07",
    timeOfDay: "13:00",
  });
});

test("a cancelled or retitled event asks to delete the todo it no longer matches", async () => {
  const db = await makeTestDb();
  await syncCalendar(db, [
    event({ id: "task-1", title: "Todo: buy milk" }),
    event({ id: "appt-1", title: "Dentist" }),
  ], CLOCK);
  await syncCalendar(db, [
    event({ id: "task-1", title: "Todo: buy milk", status: "cancelled" }),
    event({ id: "appt-1", title: "Todo: dentist follow-up" }),
  ], CLOCK);
  const task = await findBySourceLink(db, "calendar", "gcal:task-1");
  const prep = await findBySourceLink(db, "calendar", "gcal-prep:appt-1");
  expect(task?.status).toBe("open");
  expect(prep?.status).toBe("open");
  const suggestions = await listSuggestions(db);
  expect(suggestions).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ todoId: task?.id, kind: "delete" }),
      expect.objectContaining({ todoId: prep?.id, kind: "delete" }),
    ]),
  );
  expect(await findBySourceLink(db, "calendar", "gcal:appt-1")).toMatchObject({
    title: "dentist follow-up",
  });
});

test("prep skips repeating, all-day and past slots, and waits until the slot is within 7 days", async () => {
  const db = await makeTestDb();
  const clock = { today: "2026-12-05", now: "10:00" };
  const first = await syncCalendar(
    db,
    [
      event({
        id: "repeat",
        title: "Standup",
        date: "2026-12-06",
        time: "09:00",
        recurring: true,
      }),
      event({ id: "all-day", title: "Offsite", date: "2026-12-08", time: null }),
      event({ id: "past", title: "Yesterday", date: "2026-12-04", time: "15:00" }),
      event({ id: "later", title: "Far", date: "2026-12-20", time: "15:00" }),
      event({ id: "soon", title: "Soon", date: "2026-12-11", time: "15:00" }),
      event({
        id: "task-repeat",
        title: "Todo: weekly review",
        date: "2026-12-06",
        recurring: true,
      }),
    ],
    clock,
  );
  expect(first).toEqual({ tasks: 1, preps: 1 });
  expect(await findBySourceLink(db, "calendar", "gcal-prep:soon")).toMatchObject({
    title: "Prep: Soon",
    dueDate: "2026-12-11",
    timeOfDay: "14:00",
  });
  expect(await findBySourceLink(db, "calendar", "gcal-prep:repeat")).toBeNull();
  expect(await findBySourceLink(db, "calendar", "gcal-prep:all-day")).toBeNull();
  expect(await findBySourceLink(db, "calendar", "gcal-prep:past")).toBeNull();
  expect(await findBySourceLink(db, "calendar", "gcal-prep:later")).toBeNull();
  expect(await findBySourceLink(db, "calendar", "gcal:task-repeat")).toMatchObject({
    title: "weekly review",
  });

  await syncCalendar(db, [event({ id: "soon", title: "Soon", date: "2026-12-20", time: "15:00" })], clock);
  const movedOut = await findBySourceLink(db, "calendar", "gcal-prep:soon");
  expect(movedOut?.status).toBe("open");
  expect(await listSuggestions(db)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ todoId: movedOut?.id, kind: "delete" }),
    ]),
  );
});

test("an event later today keeps its prep todo after the prep slot has passed", async () => {
  const db = await makeTestDb();
  const clock = { today: "2026-12-08", now: "14:30" };
  const eventLater = event({
    id: "later-today",
    title: "Dentist",
    date: "2026-12-08",
    time: "15:00",
  });
  await syncCalendar(db, [eventLater], clock);
  const prep = await findBySourceLink(db, "calendar", "gcal-prep:later-today");
  expect(prep).toMatchObject({
    title: "Prep: Dentist",
    dueDate: "2026-12-08",
    timeOfDay: "14:00",
    status: "open",
  });
  await syncCalendar(db, [eventLater], clock);
  expect(await findBySourceLink(db, "calendar", "gcal-prep:later-today")).toMatchObject({
    status: "open",
  });
  expect(await listSuggestions(db)).toEqual([]);
});

test("a repeating Todo: event waits until it is within 7 days, and a one-off does not", async () => {
  const db = await makeTestDb();
  const clock = { today: "2026-12-05", now: "08:00" };
  const first = await syncCalendar(
    db,
    [
      event({
        id: "near",
        title: "Todo: water plants",
        date: "2026-12-06",
        recurring: true,
      }),
      event({
        id: "far",
        title: "Todo: water plants",
        date: "2026-12-20",
        recurring: true,
      }),
      event({
        id: "one-off",
        title: "Todo: file taxes",
        date: "2026-12-20",
        recurring: false,
      }),
    ],
    clock,
  );
  expect(first).toEqual({ tasks: 2, preps: 0 });
  expect(await findBySourceLink(db, "calendar", "gcal:near")).toMatchObject({
    title: "water plants",
  });
  expect(await findBySourceLink(db, "calendar", "gcal:far")).toBeNull();
  expect(await findBySourceLink(db, "calendar", "gcal:one-off")).toMatchObject({
    title: "file taxes",
    dueDate: "2026-12-20",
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
      recurring: false,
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
