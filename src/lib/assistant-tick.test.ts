import { afterEach, expect, test } from "vitest";
import { runAssistantTick } from "./assistant-tick";
import { snoozeTodo, moveTodoToTomorrow, acceptSuggestion } from "./assistant-actions";
import { addSuggestion, declineSuggestion, listSuggestions } from "./suggestions";
import { createTodo, getTodo, listDueForToday, listOpen, setStatus } from "./todos";
import type { ModelPlan } from "./assistant-plan";
import type { PushPayload, PushSubscription } from "./types";
import { makeTestDb, resetDb } from "../../test/db";

afterEach(() => resetDb());

const TZ = "Asia/Singapore";
const EIGHT_AM = new Date("2026-08-04T00:00:00.000Z");
const TWO_PM = new Date("2026-08-04T06:00:00.000Z");
const NINE_PM = new Date("2026-08-04T13:00:00.000Z");

function subscription(): PushSubscription {
  return {
    id: "sub-1",
    endpoint: "https://push.example/phone",
    p256dh: "key",
    auth: "auth",
    expirationTime: null,
    createdAt: "2026-08-04T00:00:00.000Z",
  };
}

function phones(): () => Promise<PushSubscription[]> {
  return () => Promise.resolve([subscription()]);
}

function recordSend(pushes: PushPayload[]) {
  return (_sub: PushSubscription, payload: PushPayload): Promise<"sent"> => {
    pushes.push(payload);
    return Promise.resolve("sent");
  };
}

test("the 8:00 brief is one push to Today, and a second tick does not call the model", async () => {
  const db = await makeTestDb();
  await createTodo(db, { title: "Call the clinic", dueDate: "2026-08-04", timeOfDay: "14:00" });
  const pushes: PushPayload[] = [];
  let modelCalls = 0;
  const plan = async (): Promise<ModelPlan> => {
    modelCalls += 1;
    const open = await listOpen(db);
    return {
      ranks: open.map((todo) => ({ id: todo.id, priority: "high" as const })),
      picks: open.map((todo) => todo.id),
      moves: [],
      merges: [],
      suggestComplete: [],
      suggestDelete: [],
    };
  };
  const first = await runAssistantTick({
    db,
    now: EIGHT_AM,
    tz: TZ,
    plan,
    send: recordSend(pushes),
    subscriptions: phones(),
  });
  const second = await runAssistantTick({
    db,
    now: EIGHT_AM,
    tz: TZ,
    plan,
    send: recordSend(pushes),
    subscriptions: phones(),
  });

  expect(first.brief).toBe(true);
  expect(first.modelCalls).toBe(1);
  expect(modelCalls).toBe(1);
  expect(pushes).toEqual([
    { kind: "brief", title: "Today", body: "Call the clinic", url: "/today" },
  ]);
  expect(second.brief).toBe(false);
  expect(second.modelCalls).toBe(0);
  expect(pushes).toHaveLength(1);
});

test("a due nudge has Done and Snooze, does not call the model, and is not sent twice", async () => {
  const db = await makeTestDb();
  const todo = await createTodo(db, {
    title: "Call the clinic",
    dueDate: "2026-08-04",
    timeOfDay: "14:00",
  });
  await db.query(
    `INSERT INTO assistant_deliveries (run_key, kind)
     VALUES ('plan:2026-08-04', 'plan'), ('brief:2026-08-04', 'brief')`,
  );
  const pushes: PushPayload[] = [];
  let modelCalls = 0;
  const deps = {
    db,
    now: TWO_PM,
    tz: TZ,
    plan: () => {
      modelCalls += 1;
      return Promise.resolve(null);
    },
    send: recordSend(pushes),
    subscriptions: phones(),
  };
  await runAssistantTick(deps);
  await runAssistantTick(deps);
  const nudge = pushes.find((payload) => payload.kind === "nudge");

  expect(nudge).toEqual({
    kind: "nudge",
    title: "Call the clinic",
    body: "Due 14:00",
    url: "/today",
    todoId: todo.id,
    actions: ["done", "snooze"],
  });
  expect(pushes.filter((payload) => payload.kind === "nudge")).toHaveLength(1);
  expect(modelCalls).toBe(0);
});

test("the 9:00 check-in names what slipped and does not mark it done", async () => {
  const db = await makeTestDb();
  const kept = await createTodo(db, { title: "Passport", dueDate: "2026-08-04" });
  const finished = await createTodo(db, { title: "Call the clinic", dueDate: "2026-08-04" });
  const pushes: PushPayload[] = [];
  await runAssistantTick({
    db,
    now: EIGHT_AM,
    tz: TZ,
    plan: () =>
      Promise.resolve({
        ranks: [],
        picks: [kept.id, finished.id],
        moves: [],
        merges: [],
        suggestComplete: [],
        suggestDelete: [],
      }),
    send: () => Promise.resolve("sent" as const),
    subscriptions: phones(),
  });
  await setStatus(db, finished.id, "done");
  await runAssistantTick({
    db,
    now: NINE_PM,
    tz: TZ,
    plan: () => Promise.reject(new Error("check-in must not call the model")),
    send: recordSend(pushes),
    subscriptions: phones(),
  });

  expect(pushes).toEqual([
    {
      kind: "checkin",
      title: "Check-in",
      body: "1 of 2 done. Passport to tomorrow?",
      url: "/today",
    },
  ]);
  expect((await getTodo(db, kept.id))?.status).toBe("open");
});

test("a snooze until tomorrow leaves that pick out of the check-in", async () => {
  const db = await makeTestDb();
  const kept = await createTodo(db, { title: "Call the clinic", dueDate: "2026-08-04" });
  const putOff = await createTodo(db, { title: "Passport", dueDate: "2026-08-11" });
  const pushes: PushPayload[] = [];
  await runAssistantTick({
    db,
    now: EIGHT_AM,
    tz: TZ,
    plan: () =>
      Promise.resolve({
        ranks: [],
        picks: [putOff.id, kept.id],
        moves: [],
        merges: [],
        suggestComplete: [],
        suggestDelete: [],
      }),
    send: () => Promise.resolve("sent" as const),
    subscriptions: phones(),
  });
  await snoozeTodo(db, putOff.id, "2026-08-04", "08:00");
  await runAssistantTick({
    db,
    now: NINE_PM,
    tz: TZ,
    plan: () => Promise.reject(new Error("check-in must not call the model")),
    send: recordSend(pushes),
    subscriptions: phones(),
  });
  expect(pushes[0]?.body).toBe("0 of 1 done. Call the clinic to tomorrow?");
});

test("Snooze moves a timed todo one hour later, and Tomorrow moves it to the next day", async () => {
  const db = await makeTestDb();
  const todo = await createTodo(db, {
    title: "Call the clinic",
    dueDate: "2026-08-04",
    timeOfDay: "14:00",
  });
  const snoozed = await snoozeTodo(db, todo.id, "2026-08-04", "14:00");
  expect(snoozed?.timeOfDay).toBe("15:00");
  expect(snoozed?.dueDate).toBe("2026-08-04");
  const late = await createTodo(db, {
    title: "Morning call",
    dueDate: "2026-08-04",
    timeOfDay: "09:00",
  });
  const lateSnooze = await snoozeTodo(db, late.id, "2026-08-04", "18:00");
  expect(lateSnooze?.timeOfDay).toBe("19:00");
  expect(lateSnooze?.dueDate).toBe("2026-08-04");
  await db.query(
    `INSERT INTO assistant_picks (day, todo_id, position) VALUES ('2026-08-04', $1, 1)`,
    [todo.id],
  );
  const moved = await moveTodoToTomorrow(db, todo.id, "2026-08-04");
  expect(moved?.dueDate).toBe("2026-08-05");
  expect((await listDueForToday(db, "2026-08-04")).map((row) => row.id)).toEqual([late.id]);
});

test("Tomorrow on a future pick keeps its date and leaves Today", async () => {
  const db = await makeTestDb();
  const todo = await createTodo(db, {
    title: "Passport",
    dueDate: "2026-08-11",
    timeOfDay: "09:00",
  });
  await db.query(
    `INSERT INTO assistant_picks (day, todo_id, position) VALUES ('2026-08-04', $1, 1)`,
    [todo.id],
  );
  const moved = await moveTodoToTomorrow(db, todo.id, "2026-08-04");
  expect(moved?.dueDate).toBe("2026-08-11");
  expect(moved?.timeOfDay).toBe("09:00");
  expect(await listDueForToday(db, "2026-08-04")).toEqual([]);
});

test("Snooze on a timed future pick keeps its date and hides it until tomorrow", async () => {
  const db = await makeTestDb();
  const todo = await createTodo(db, {
    title: "Dentist",
    dueDate: "2026-08-11",
    timeOfDay: "15:00",
  });
  await db.query(
    `INSERT INTO assistant_picks (day, todo_id, position) VALUES ('2026-08-04', $1, 1)`,
    [todo.id],
  );
  const snoozed = await snoozeTodo(db, todo.id, "2026-08-04", "08:00");
  expect(snoozed?.dueDate).toBe("2026-08-11");
  expect(snoozed?.timeOfDay).toBe("15:00");
  expect(snoozed?.snoozedUntil).toBe("2026-08-05");
  expect(await listDueForToday(db, "2026-08-04")).toEqual([]);
});

test("a complete proposal marks done only when the tap accepts it, and a second Done stays done", async () => {
  const db = await makeTestDb();
  const todo = await createTodo(db, { title: "Finish report" });
  const suggestion = await addSuggestion(db, { todoId: todo.id, kind: "complete" });
  if (!suggestion) throw new Error("proposal was not stored");
  expect((await getTodo(db, todo.id))?.status).toBe("open");
  await acceptSuggestion(db, suggestion.id);
  expect((await getTodo(db, todo.id))?.status).toBe("done");
  const again = await setStatus(db, todo.id, "done");
  expect(again?.status).toBe("done");
  expect(await listOpen(db)).toEqual([]);
});

test("Keep hides a proposal and a later pass does not raise it", async () => {
  const db = await makeTestDb();
  const todo = await createTodo(db, { title: "Finish report" });
  const suggestion = await addSuggestion(db, { todoId: todo.id, kind: "delete" });
  if (!suggestion) throw new Error("proposal was not stored");
  expect(await declineSuggestion(db, suggestion.id)).toBe(true);
  expect(await listSuggestions(db)).toEqual([]);
  expect(await addSuggestion(db, { todoId: todo.id, kind: "delete" })).toBeNull();
  expect((await getTodo(db, todo.id))?.status).toBe("open");
});

test("a failed brief push retries the send and does not plan again", async () => {
  const db = await makeTestDb();
  await createTodo(db, { title: "Call the clinic", dueDate: "2026-08-04" });
  const pushes: PushPayload[] = [];
  let sends = 0;
  const plan = () => {
    sends += 1;
    return Promise.resolve(null);
  };
  const first = await runAssistantTick({
    db,
    now: EIGHT_AM,
    tz: TZ,
    plan,
    send: () => Promise.resolve("failed"),
    subscriptions: phones(),
  });
  const second = await runAssistantTick({
    db,
    now: EIGHT_AM,
    tz: TZ,
    plan,
    send: recordSend(pushes),
    subscriptions: phones(),
  });
  expect(first.modelCalls).toBe(1);
  expect(second.modelCalls).toBe(0);
  expect(sends).toBe(1);
  expect(pushes).toHaveLength(1);
  expect(pushes[0]?.kind).toBe("brief");
});
