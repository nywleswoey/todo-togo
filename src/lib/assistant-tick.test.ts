import { afterEach, expect, test } from "vitest";
import { runAssistantTick } from "./assistant-tick";
import { snoozeTodo, moveTodoToTomorrow, markTodoDone, acceptSuggestion } from "./assistant-actions";
import { addSuggestion } from "./suggestions";
import { createTodo, getTodo, listOpen } from "./todos";
import type { ModelPlan } from "./assistant-plan";
import type { PushPayload, PushSubscription } from "./types";
import { makeTestDb, resetDb } from "../../test/db";

afterEach(() => resetDb());

const TZ = "Asia/Singapore";
const EIGHT_AM = new Date("2026-08-04T00:00:00.000Z");
const TWO_PM = new Date("2026-08-04T06:00:00.000Z");
const NINE_PM = new Date("2026-08-04T13:00:00.000Z");

function subscription(maxActions: number | null): PushSubscription {
  return {
    id: "sub-1",
    endpoint: "https://push.example/phone",
    p256dh: "key",
    auth: "auth",
    expirationTime: null,
    maxActions,
    createdAt: "2026-08-04T00:00:00.000Z",
  };
}

function phones(maxActions: number | null): () => Promise<PushSubscription[]> {
  return () => Promise.resolve([subscription(maxActions)]);
}

function recordSend(pushes: PushPayload[]) {
  return (_sub: PushSubscription, payload: PushPayload): Promise<"sent"> => {
    pushes.push(payload);
    return Promise.resolve("sent");
  };
}

test("question 4: the 8:00 brief is one push to Today, and a second tick does not call the model", async () => {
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
      brief: "Call the clinic",
    };
  };
  const first = await runAssistantTick({
    db,
    now: EIGHT_AM,
    tz: TZ,
    plan,
    send: recordSend(pushes),
    subscriptions: phones(2),
  });
  const second = await runAssistantTick({
    db,
    now: EIGHT_AM,
    tz: TZ,
    plan,
    send: recordSend(pushes),
    subscriptions: phones(2),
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

test("question 4: a due nudge has Done and Snooze, does not call the model, and is not sent twice", async () => {
  const db = await makeTestDb();
  const todo = await createTodo(db, {
    title: "Call the clinic",
    dueDate: "2026-08-04",
    timeOfDay: "14:00",
  });
  await db.query(
    `INSERT INTO assistant_deliveries (run_key, kind) VALUES ('brief:2026-08-04', 'brief')`,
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
    subscriptions: phones(2),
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

test("a phone that reports fewer than two actions gets a nudge that opens Today", async () => {
  const db = await makeTestDb();
  await createTodo(db, { title: "Call the clinic", dueDate: "2026-08-04", timeOfDay: "14:00" });
  const pushes: PushPayload[] = [];
  await runAssistantTick({
    db,
    now: TWO_PM,
    tz: TZ,
    plan: () => Promise.resolve(null),
    send: recordSend(pushes),
    subscriptions: phones(0),
  });
  const nudge = pushes.find((payload) => payload.kind === "nudge");
  expect(nudge?.actions).toBeUndefined();
  expect(nudge?.url).toBe("/today");
});

test("question 4: the 9:00 check-in names what slipped and does not mark it done", async () => {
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
        brief: "Passport, Call the clinic",
      }),
    send: () => Promise.resolve("sent" as const),
    subscriptions: phones(2),
  });
  await markTodoDone(db, finished.id);
  await runAssistantTick({
    db,
    now: NINE_PM,
    tz: TZ,
    plan: () => Promise.reject(new Error("check-in must not call the model")),
    send: recordSend(pushes),
    subscriptions: phones(2),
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

test("Snooze moves a timed todo one hour later, and Tomorrow moves it to the next day", async () => {
  const db = await makeTestDb();
  const todo = await createTodo(db, {
    title: "Call the clinic",
    dueDate: "2026-08-04",
    timeOfDay: "14:00",
  });
  const snoozed = await snoozeTodo(db, todo.id, "2026-08-04");
  expect(snoozed?.timeOfDay).toBe("15:00");
  expect(snoozed?.dueDate).toBe("2026-08-04");
  const moved = await moveTodoToTomorrow(db, todo.id, "2026-08-04");
  expect(moved?.dueDate).toBe("2026-08-05");
});

test("a complete proposal marks done only when the tap accepts it, and a second Done stays done", async () => {
  const db = await makeTestDb();
  const todo = await createTodo(db, { title: "Finish report" });
  const suggestion = await addSuggestion(db, { todoId: todo.id, kind: "complete" });
  expect((await getTodo(db, todo.id))?.status).toBe("open");
  await acceptSuggestion(db, suggestion.id);
  expect((await getTodo(db, todo.id))?.status).toBe("done");
  const again = await markTodoDone(db, todo.id);
  expect(again?.status).toBe("done");
  expect(await listOpen(db)).toEqual([]);
});
