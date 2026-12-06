import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { GET } from "@/app/api/calendar/status/route";
import { __setInboxDb } from "@/lib/db";
import { createTodo, listBySource } from "@/lib/todos";
import { makeTestDb, resetDb } from "../../../../../test/db";
import { clearSyncOverrides, __setSyncOverrides } from "@/lib/sources/run";
import { POST } from "./route";

/**
 * Intent: the task goal. The personal calendar is read every 15 minutes
 * through this entrypoint, and a wrong bearer writes nothing.
 */

// 7:30 AM in Singapore, the default SERVER_TZ. The route also runs the tick,
// which calls no model before the 8:00 brief.
const BEFORE_BRIEF = new Date("2027-02-01T23:30:00.000Z");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(BEFORE_BRIEF);
});

afterEach(() => {
  vi.useRealTimers();
  delete process.env.CRON_SECRET;
  clearSyncOverrides();
  resetDb();
});

test("a missing or wrong bearer writes nothing, and the matching bearer runs the sync the 15-minute schedule calls", async () => {
  process.env.CRON_SECRET = "test-secret";
  const db = await makeTestDb();
  const chore = await createTodo(db, {
    title: "Pay rent",
    dueDate: "2027-01-01",
    source: "chore",
    sourceLink: "chore:pay rent",
    recurrence: { freq: "monthly", day: 1 },
  });
  await db.query(`UPDATE todos SET status = 'done' WHERE id = $1`, [chore.id]);
  __setSyncOverrides({
    today: "2027-02-01",
    events: [
      {
        id: "task-9",
        title: "Todo: file taxes",
        status: "confirmed",
        date: "2027-02-02",
        time: "10:00",
        declined: false,
        recurring: false,
      },
    ],
  });

  const missing = await POST(
    new Request("http://test/api/sources/sync", { method: "POST" }),
  );
  expect(missing.status).toBe(401);
  expect(await listBySource(db, "calendar")).toHaveLength(0);
  expect((await listBySource(db, "chore"))[0].status).toBe("done");

  const rejected = await POST(
    new Request("http://test/api/sources/sync", {
      method: "POST",
      headers: { authorization: "Bearer wrong-secret" },
    }),
  );
  expect(rejected.status).toBe(401);
  expect(await listBySource(db, "calendar")).toHaveLength(0);
  expect((await listBySource(db, "chore"))[0].status).toBe("done");

  const accepted = await POST(
    new Request("http://test/api/sources/sync", {
      method: "POST",
      headers: { authorization: "Bearer test-secret" },
    }),
  );
  expect(accepted.status).toBe(200);
  expect((await listBySource(db, "chore"))[0]).toMatchObject({
    status: "open",
    dueDate: "2027-02-01",
  });
  expect(await listBySource(db, "calendar")).toMatchObject([
    {
      title: "file taxes",
      sourceLink: "gcal:task-9",
      dueDate: "2027-02-02",
      timeOfDay: "10:00",
    },
  ]);
});

// Intent: the one 15-minute schedule runs the sources sync, then the assistant tick.
test("one scheduled call syncs the calendar, then the tick nudges the task the sync just wrote", async () => {
  process.env.CRON_SECRET = "test-secret";
  const db = await makeTestDb();
  __setSyncOverrides({
    events: [
      {
        id: "task-7",
        title: "Todo: call the bank",
        status: "confirmed",
        date: "2027-02-02",
        time: "07:00",
        declined: false,
        recurring: false,
      },
    ],
  });

  const res = await POST(
    new Request("http://test/api/sources/sync", {
      method: "POST",
      headers: { authorization: "Bearer test-secret" },
    }),
  );

  expect(res.status).toBe(200);
  expect(await listBySource(db, "calendar")).toMatchObject([
    { title: "call the bank", dueDate: "2027-02-02", timeOfDay: "07:00" },
  ]);
  expect(await res.json()).toMatchObject({
    sync: { calendar: { tasks: 1, preps: 0 } },
    tick: { brief: false, nudges: 1 },
  });
});

test("a failed sync leaves its error on the calendar line, and a later success clears it", async () => {
  process.env.CRON_SECRET = "test-secret";
  await makeTestDb();
  __setInboxDb({
    query: () => Promise.reject(new Error("inbox down")),
  });
  __setSyncOverrides({ today: "2026-12-05", events: [] });
  const failed = await POST(
    new Request("http://test/api/sources/sync", {
      method: "POST",
      headers: { authorization: "Bearer test-secret" },
    }),
  );
  expect(failed.status).toBe(200);
  expect(await (await GET()).json()).toMatchObject({ lastError: "inbox down" });

  __setInboxDb(null);
  const cleared = await POST(
    new Request("http://test/api/sources/sync", {
      method: "POST",
      headers: { authorization: "Bearer test-secret" },
    }),
  );
  expect(cleared.status).toBe(200);
  expect(await (await GET()).json()).toMatchObject({ lastError: null });
});
