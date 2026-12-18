import { afterEach, expect, test } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { GET, POST } from "@/app/api/todos/route";
import { processCapture } from "./capture";
import { savePushSubscription, listPushSubscriptions } from "./push-subscriptions";
import { applySchema } from "./schema";
import { addSuggestion, listSuggestions } from "./suggestions";
import {
  createTodo,
  deleteTodo,
  listOpen,
  setPriority,
  updateTodo,
} from "./todos";
import { makeTestDb, resetDb } from "../../test/db";

afterEach(() => resetDb());

/** The todos table as it stood before priority, time, snooze and source. */
const PREVIOUS_TODOS = `
CREATE TABLE todos (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title             text NOT NULL,
  status            text NOT NULL DEFAULT 'open'
                      CHECK (status IN ('open', 'done', 'archived')),
  due_date          date,
  source_transcript text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX todos_open_sort
  ON todos (due_date ASC NULLS LAST, created_at DESC)
  WHERE status = 'open';
`;

async function execSql(db: PGlite, sql: string): Promise<void> {
  for (const stmt of sql.split(";").map((s) => s.trim()).filter(Boolean)) {
    await db.query(stmt);
  }
}

test("existing todos keep title, status, date and transcript, and gain a source", async () => {
  const db = new PGlite();
  await execSql(db, PREVIOUS_TODOS);
  const voice = await db.query<{ id: string; updated_at: string }>(
    `INSERT INTO todos (title, status, due_date, source_transcript)
     VALUES ('call dentist', 'open', '2026-07-26', 'call the dentist tomorrow')
     RETURNING id, updated_at::text AS updated_at`,
  );
  const tap = await db.query<{ id: string; updated_at: string }>(
    `INSERT INTO todos (title, status, due_date)
     VALUES ('buy milk', 'open', NULL)
     RETURNING id, updated_at::text AS updated_at`,
  );

  await applySchema(db);

  const rows = await listOpen(db);
  const migratedVoice = rows.find((t) => t.id === voice.rows[0].id);
  const migratedTap = rows.find((t) => t.id === tap.rows[0].id);
  expect(migratedVoice).toMatchObject({
    title: "call dentist",
    status: "open",
    dueDate: "2026-07-26",
    sourceTranscript: "call the dentist tomorrow",
    priority: "normal",
    timeOfDay: null,
    snoozedUntil: null,
    source: "voice",
    sourceLink: null,
    updatedAt: voice.rows[0].updated_at,
  });
  expect(migratedTap).toMatchObject({
    title: "buy milk",
    status: "open",
    dueDate: null,
    sourceTranscript: null,
    priority: "normal",
    source: "tap",
    sourceLink: null,
    updatedAt: tap.rows[0].updated_at,
  });

  await setPriority(db, voice.rows[0].id, "high");
  await db.query(`UPDATE todos SET source = 'email' WHERE id = $1`, [
    tap.rows[0].id,
  ]);
  await applySchema(db);
  const again = await listOpen(db);
  expect(again.find((t) => t.id === voice.rows[0].id)?.priority).toBe("high");
  expect(again.find((t) => t.id === tap.rows[0].id)?.source).toBe("email");
});

test("a priority set before the rest of the columns exist is kept", async () => {
  const db = new PGlite();
  await execSql(db, PREVIOUS_TODOS);
  await db.query(
    `ALTER TABLE todos ADD COLUMN priority text NOT NULL DEFAULT 'normal'`,
  );
  const ranked = await db.query<{ id: string }>(
    `INSERT INTO todos (title, source_transcript, priority)
     VALUES ('ranked', 'ranked by voice', 'high')
     RETURNING id`,
  );
  await applySchema(db);
  const row = (await listOpen(db)).find((t) => t.id === ranked.rows[0].id);
  expect(row?.priority).toBe("high");
  expect(row?.source).toBe("voice");
});

test("a new database accepts the schema twice", async () => {
  const db = new PGlite();
  await applySchema(db);
  await applySchema(db);
  const created = await createTodo(db, { title: "once" });
  expect(created.priority).toBe("normal");
  expect(created.source).toBe("tap");
});

test("todos store priority, time, snooze, source and a link back", async () => {
  const db = await makeTestDb();
  const stored = await createTodo(db, {
    title: "pay rent",
    priority: "high",
    timeOfDay: "09:00",
    snoozedUntil: "2026-08-01",
    source: "email",
    sourceLink: "https://mail.example/msg/1",
  });
  expect(stored).toMatchObject({
    priority: "high",
    timeOfDay: "09:00",
    snoozedUntil: "2026-08-01",
    source: "email",
    sourceLink: "https://mail.example/msg/1",
  });

  const ranked = await setPriority(db, stored.id, "low");
  expect(ranked?.priority).toBe("low");
  const moved = await updateTodo(db, stored.id, {
    timeOfDay: "18:30",
    snoozedUntil: null,
  });
  expect(moved).toMatchObject({
    timeOfDay: "18:30",
    snoozedUntil: null,
    source: "email",
    sourceLink: "https://mail.example/msg/1",
  });
  await db.query(
    `INSERT INTO todos (title, source, source_link)
     VALUES ('other', 'calendar', 'event-9')`,
  );

  const sources = ["voice", "tap", "email", "chore", "calendar", "claude", "bill"] as const;
  for (const source of sources) {
    const row = await createTodo(db, {
      title: source,
      source,
      sourceLink: `link-${source}`,
    });
    expect(row.source).toBe(source);
    expect(row.sourceLink).toBe(`link-${source}`);
  }

  await expect(
    createTodo(db, { title: "bad", priority: "urgent" as "high" }),
  ).rejects.toThrow();
  await expect(
    createTodo(db, { title: "bad", source: "sms" as "tap" }),
  ).rejects.toThrow();
  await expect(
    createTodo(db, { title: "bad", timeOfDay: "9:00" }),
  ).rejects.toThrow();
  await expect(
    createTodo(db, {
      title: "dup",
      source: "calendar",
      sourceLink: "event-9",
    }),
  ).rejects.toThrow();
  const blank = await createTodo(db, {
    title: "no link",
    source: "chore",
    sourceLink: "  ",
  });
  expect(blank.sourceLink).toBeNull();
});

test("a voice capture is stored as source voice", async () => {
  const db = await makeTestDb();
  const result = await processCapture(
    db,
    {
      intent: "capture",
      transcript: "buy milk",
      captures: [{ title: "buy milk", due_date: null }],
      command: null,
    },
    "2026-12-05",
  );
  expect(result.created[0]?.source).toBe("voice");
  expect(result.created[0]?.sourceTranscript).toBe("buy milk");
});

test("suggestions wait for a tap, and a push subscription is stored once per endpoint", async () => {
  const db = await makeTestDb();
  const todo = await createTodo(db, { title: "finish report" });
  const complete = await addSuggestion(db, { todoId: todo.id, kind: "complete" });
  await addSuggestion(db, { todoId: todo.id, kind: "delete" });
  const again = await addSuggestion(db, { todoId: todo.id, kind: "complete" });
  if (!complete || !again) throw new Error("proposal was not stored");
  expect(again.id).toBe(complete.id);
  const pending = await listSuggestions(db);
  expect(pending.map((s) => s.kind).sort()).toEqual(["complete", "delete"]);
  expect(pending.every((s) => s.todoId === todo.id)).toBe(true);
  await expect(
    addSuggestion(db, { todoId: todo.id, kind: "merge" as "complete" }),
  ).rejects.toThrow();

  await deleteTodo(db, todo.id);
  expect(await listSuggestions(db)).toEqual([]);

  const first = await savePushSubscription(db, {
    endpoint: "https://push.example/phone",
    expirationTime: 1_700_000_000_000,
    keys: { p256dh: "key-1", auth: "auth-1" },
  });
  const updated = await savePushSubscription(db, {
    endpoint: "https://push.example/phone",
    expirationTime: null,
    keys: { p256dh: "key-2", auth: "auth-2" },
  });
  expect(first.expirationTime).toBe(1_700_000_000_000);
  expect(updated.id).toBe(first.id);
  expect(await listPushSubscriptions(db)).toEqual([
    expect.objectContaining({
      id: first.id,
      endpoint: "https://push.example/phone",
      p256dh: "key-2",
      auth: "auth-2",
      expirationTime: null,
    }),
  ]);
  await expect(
    savePushSubscription(db, {
      endpoint: "https://push.example/other",
      keys: { p256dh: "", auth: "auth" },
    }),
  ).rejects.toThrow("p256dh is required");
});

function readRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null) {
    throw new Error(`${label} is not an object`);
  }
  return value as Record<string, unknown>;
}

function readString(value: unknown, label: string): string {
  if (typeof value !== "string") throw new Error(`${label} is not a string`);
  return value;
}

test("the home list endpoint returns the new fields and still lists the todo", async () => {
  await makeTestDb();
  const created = await POST(
    new Request("http://test/api/todos", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "soon", dueDate: "2026-07-26" }),
    }),
  );
  expect(created.status).toBe(201);
  const createdBody: unknown = await created.json();
  const todo = readRecord(readRecord(createdBody, "body").todo, "todo");
  expect(readString(todo.title, "title")).toBe("soon");
  expect(todo.dueDate).toBe("2026-07-26");
  expect(todo.priority).toBe("normal");
  expect(todo.timeOfDay).toBeNull();
  expect(todo.snoozedUntil).toBeNull();
  expect(todo.source).toBe("tap");
  expect(todo.sourceLink).toBeNull();

  const listBody: unknown = await (await GET()).json();
  const todos = readRecord(listBody, "list").todos;
  if (!Array.isArray(todos) || todos.length !== 1) {
    throw new Error("expected one open todo");
  }
  const listed = readRecord(todos[0], "listed todo");
  expect(listed.id).toBe(todo.id);
  expect(listed.title).toBe("soon");
  expect(listed.dueDate).toBe("2026-07-26");
  expect(listed.priority).toBe("normal");
  expect(listed.source).toBe("tap");
});
