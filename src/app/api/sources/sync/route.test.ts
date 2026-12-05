import { readFileSync } from "node:fs";
import { afterEach, expect, test } from "vitest";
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

afterEach(() => {
  delete process.env.ASSISTANT_CRON_SECRET;
  clearSyncOverrides();
  resetDb();
});

test("a wrong bearer writes nothing, and the matching bearer runs the sync the 15-minute workflow calls", async () => {
  process.env.ASSISTANT_CRON_SECRET = "test-secret";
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

  const workflow = readFileSync(
    new URL("../../../../../.github/workflows/sync-sources.yml", import.meta.url),
    "utf8",
  );
  expect(workflow).toContain('cron: "*/15 * * * *"');
  expect(workflow).toContain("https://todo-togo.vercel.app/api/sources/sync");
});

test("a failed sync leaves its error on the calendar line, and a later success clears it", async () => {
  process.env.ASSISTANT_CRON_SECRET = "test-secret";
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
