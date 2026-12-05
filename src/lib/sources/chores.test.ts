import { afterEach, expect, test } from "vitest";
import { processCapture } from "@/lib/capture";
import { listBySource, setStatus } from "@/lib/todos";
import { makeTestDb, resetDb } from "../../../test/db";
import { syncChores } from "./chores";

/**
 * Intent: the task goal. A chore said once by voice comes back on its schedule.
 */

afterEach(() => resetDb());

test("pay rent on the 1st is one chore and opens again on the next 1st", async () => {
  const db = await makeTestDb();
  const spoken = await processCapture(
    db,
    {
      intent: "capture",
      transcript: "pay rent on the 1st",
      captures: [
        {
          title: "Pay rent",
          due_date: null,
          recurrence: {
            freq: "monthly",
            day: 1,
            weekday: null,
            month: null,
          },
        },
      ],
      command: null,
    },
    { today: "2026-12-05" },
  );
  expect(spoken.created).toHaveLength(1);
  expect(spoken.created[0]).toMatchObject({
    title: "Pay rent",
    source: "chore",
    sourceLink: "chore:pay rent",
    dueDate: "2027-01-01",
    status: "open",
    recurrence: { freq: "monthly", day: 1 },
  });

  await processCapture(
    db,
    {
      intent: "capture",
      transcript: "pay rent on the 1st",
      captures: [
        {
          title: "Pay rent",
          due_date: null,
          recurrence: { freq: "monthly", day: 1, weekday: null, month: null },
        },
      ],
      command: null,
    },
    { today: "2026-12-06" },
  );
  expect(await listBySource(db, "chore")).toHaveLength(1);

  await setStatus(db, spoken.created[0].id, "done");
  const dayBefore = await syncChores(db, "2027-01-31");
  expect(dayBefore.reopened).toBe(0);
  expect((await listBySource(db, "chore"))[0]).toMatchObject({
    status: "done",
    dueDate: "2027-01-01",
  });

  const onTheFirst = await syncChores(db, "2027-02-01");
  expect(onTheFirst.reopened).toBe(1);
  expect((await listBySource(db, "chore"))[0]).toMatchObject({
    status: "open",
    dueDate: "2027-02-01",
  });
});

test("a one-off capture is not a chore and is not reopened", async () => {
  const db = await makeTestDb();
  await processCapture(
    db,
    {
      intent: "capture",
      transcript: "buy milk",
      captures: [{ title: "Buy milk", due_date: "2026-12-06", recurrence: null }],
      command: null,
    },
    { today: "2026-12-05" },
  );
  const voice = await listBySource(db, "voice");
  expect(voice).toHaveLength(1);
  expect(voice[0].recurrence).toBeNull();
  await setStatus(db, voice[0].id, "done");
  const synced = await syncChores(db, "2027-02-01");
  expect(synced.reopened).toBe(0);
  expect((await listBySource(db, "voice"))[0].status).toBe("done");
});
