import { afterEach, expect, test } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { PATCH } from "@/app/api/todos/[id]/route";
import { __setInboxDb } from "@/lib/db";
import { acceptSuggestion } from "@/lib/assistant-actions";
import { StatusChangeError } from "@/lib/todo-status";
import { addSuggestion, listSuggestions } from "@/lib/suggestions";
import { getTodo, listOpen, setStatus } from "@/lib/todos";
import { makeTestDb, resetDb } from "../../../test/db";
import { syncEmail, writeGroupedDone, writeGroupedUndo } from "./inbox";

/**
 * Intent: the task goal. Inbox-zero needs-attention items become linked todos,
 * and Done in either app closes both.
 */

afterEach(() => resetDb());

async function itemsDb(): Promise<PGlite> {
  const db = new PGlite();
  await db.query(`
    CREATE TABLE items (
      id bigserial PRIMARY KEY,
      dedupe_key text NOT NULL,
      status text NOT NULL,
      snooze_until timestamptz,
      previous_status text,
      previous_snooze_until timestamptz,
      sender text,
      subject text,
      why text,
      body text,
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  return db;
}

const NOW = new Date("2026-12-05T05:00:00Z");

test("a needs-attention item becomes one linked todo and skips done, snoozed and duplicate copies", async () => {
  const todos = await makeTestDb();
  const inbox = await itemsDb();
  await inbox.query(
    `INSERT INTO items (dedupe_key, status, sender, subject, why, body, updated_at)
     VALUES
       ('msg-1', 'open', 'billing@example.com', 'Invoice 42', 'Payment due', 'SECRET BODY TEXT', '2026-12-01T00:00:00Z'),
       ('msg-1', 'open', 'billing@example.com', 'Invoice 42 old', 'older copy', 'SECRET BODY TEXT', '2026-11-01T00:00:00Z'),
       ('msg-done', 'done', 'done@example.com', 'Already done', 'finished', 'SECRET BODY TEXT', '2026-12-01T00:00:00Z'),
       ('msg-later', 'snoozed', 'later@example.com', 'Later', 'not yet', 'SECRET BODY TEXT', '2026-12-01T00:00:00Z')`,
  );
  await inbox.query(
    `UPDATE items SET snooze_until = '2099-01-01T00:00:00Z' WHERE dedupe_key = 'msg-later'`,
  );

  const first = await syncEmail(todos, inbox, NOW);
  const second = await syncEmail(todos, inbox, NOW);
  const open = await listOpen(todos);

  expect(first.created).toBe(1);
  expect(second.created).toBe(0);
  expect(open).toHaveLength(1);
  expect(open[0]).toMatchObject({
    title: "Invoice 42",
    source: "email",
    sourceLink: "inbox-zero:msg-1",
    sourceDetail: "billing@example.com — Payment due",
    sourceTranscript: null,
  });
  expect(JSON.stringify(open[0])).not.toContain("SECRET BODY TEXT");

  await inbox.query(
    `INSERT INTO items (dedupe_key, status, subject, updated_at)
     VALUES ('msg-1', 'done', 'Invoice 42 archived copy', '2026-12-04T00:00:00Z')`,
  );
  const withDoneSibling = await syncEmail(todos, inbox, NOW);
  expect(withDoneSibling.closed).toBe(0);
  expect(await listOpen(todos)).toHaveLength(1);
});

test("Done in todo-togo writes the grouped inbox-zero patch, and Done there closes the todo", async () => {
  const todos = await makeTestDb();
  const inbox = await itemsDb();
  __setInboxDb(inbox);
  await inbox.query(
    `INSERT INTO items (dedupe_key, status, sender, subject, why, snooze_until, updated_at)
     VALUES
       ('msg-2', 'open', 'a@example.com', 'Sign form', 'Needs a signature', NULL, '2026-12-02T00:00:00Z'),
       ('msg-2', 'snoozed', 'a@example.com', 'Sign form', 'Needs a signature', '2020-01-01T00:00:00Z', '2026-12-01T00:00:00Z')`,
  );
  await syncEmail(todos, inbox, NOW);
  const todo = (await listOpen(todos))[0];

  const patched = await PATCH(
    new Request("http://test", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "done" }),
    }),
    { params: Promise.resolve({ id: todo.id }) },
  );
  expect(patched.status).toBe(200);

  const { rows } = await inbox.query<{
    status: string;
    previous_status: string;
    snooze_until: string | null;
  }>(
    `SELECT status, previous_status, snooze_until::text AS snooze_until
     FROM items WHERE dedupe_key = 'msg-2' ORDER BY updated_at`,
  );
  expect(rows).toEqual([
    { status: "done", previous_status: "open", snooze_until: null },
    { status: "done", previous_status: "open", snooze_until: null },
  ]);
  expect(await listOpen(todos)).toHaveLength(0);

  const again = await writeGroupedDone(inbox, "msg-2");
  expect(again).toEqual({ written: false, reason: "already-done" });

  const undone = await PATCH(
    new Request("http://test", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "open" }),
    }),
    { params: Promise.resolve({ id: todo.id }) },
  );
  expect(undone.status).toBe(200);
  expect((await getTodo(todos, todo.id))?.status).toBe("open");
  const restored = await inbox.query<{
    status: string;
    previous_status: string | null;
  }>(
    `SELECT status, previous_status FROM items WHERE dedupe_key = 'msg-2'`,
  );
  expect(restored.rows.every((row) => row.status === "open")).toBe(true);
  expect(restored.rows.every((row) => row.previous_status === null)).toBe(true);

  await writeGroupedDone(inbox, "msg-2");
  await setStatus(todos, todo.id, "done");
  const failing = {
    query: () => Promise.reject(new Error("inbox down")),
  };
  __setInboxDb(failing);
  const failedUndo = await PATCH(
    new Request("http://test", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "open" }),
    }),
    { params: Promise.resolve({ id: todo.id }) },
  );
  expect(failedUndo.status).toBe(502);
  expect((await getTodo(todos, todo.id))?.status).toBe("done");
});

test("Done still writes when one copy is already done and a sibling is open", async () => {
  const todos = await makeTestDb();
  const inbox = await itemsDb();
  __setInboxDb(inbox);
  await inbox.query(
    `INSERT INTO items (dedupe_key, status, subject, updated_at)
     VALUES
       ('msg-mix', 'open', 'Invoice', '2026-12-05T00:00:00Z'),
       ('msg-mix', 'done', 'Invoice', '2026-12-04T00:00:00Z')`,
  );
  await syncEmail(todos, inbox, NOW);
  const todo = (await listOpen(todos))[0];
  const patched = await PATCH(
    new Request("http://test", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "done" }),
    }),
    { params: Promise.resolve({ id: todo.id }) },
  );
  expect(patched.status).toBe(200);
  const { rows } = await inbox.query<{ status: string }>(
    `SELECT status FROM items WHERE dedupe_key = 'msg-mix'`,
  );
  expect(rows).toEqual([{ status: "done" }, { status: "done" }]);
  expect(await writeGroupedUndo(inbox, "msg-mix")).toMatchObject({ written: true });
});

test("an inbox-zero Done closes the linked todo, and an undo reopens it", async () => {
  const todos = await makeTestDb();
  const inbox = await itemsDb();
  await inbox.query(
    `INSERT INTO items (dedupe_key, status, subject, updated_at)
     VALUES ('msg-3', 'open', 'Reply to Sam', '2026-12-03T00:00:00Z')`,
  );
  await syncEmail(todos, inbox, NOW);
  const created = (await listOpen(todos))[0];

  await inbox.query(`UPDATE items SET status = 'done' WHERE dedupe_key = 'msg-3'`);
  const closed = await syncEmail(todos, inbox, NOW);
  expect(closed.closed).toBe(1);
  expect((await getTodo(todos, created.id))?.status).toBe("done");

  await inbox.query(`UPDATE items SET status = 'open' WHERE dedupe_key = 'msg-3'`);
  const reopened = await syncEmail(todos, inbox, NOW);
  expect(reopened.reopened).toBe(1);
  expect((await getTodo(todos, created.id))?.status).toBe("open");
});

test("a failed inbox write leaves the todo open, and a missing item does not discard it", async () => {
  const todos = await makeTestDb();
  const inbox = await itemsDb();
  await inbox.query(
    `INSERT INTO items (dedupe_key, status, subject) VALUES ('msg-4', 'open', 'Keep me')`,
  );
  await syncEmail(todos, inbox, NOW);
  const todo = (await listOpen(todos))[0];

  const failing = {
    query: () => Promise.reject(new Error("inbox down")),
  };
  __setInboxDb(failing);
  const failed = await PATCH(
    new Request("http://test", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "done" }),
    }),
    { params: Promise.resolve({ id: todo.id }) },
  );
  expect(failed.status).toBe(502);
  expect((await getTodo(todos, todo.id))?.status).toBe("open");

  __setInboxDb(inbox);
  await inbox.query(`DELETE FROM items WHERE dedupe_key = 'msg-4'`);
  const missing = await PATCH(
    new Request("http://test", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "done" }),
    }),
    { params: Promise.resolve({ id: todo.id }) },
  );
  expect(missing.status).toBe(200);
  expect((await getTodo(todos, todo.id))?.status).toBe("done");
});

test("accepting a mark-done proposal closes the email too, and a failed write keeps the proposal", async () => {
  const todos = await makeTestDb();
  const inbox = await itemsDb();
  __setInboxDb(inbox);
  await inbox.query(
    `INSERT INTO items (dedupe_key, status, subject, updated_at)
     VALUES ('msg-accept', 'open', 'Invoice', '2026-12-05T00:00:00Z')`,
  );
  await syncEmail(todos, inbox, NOW);
  const todo = (await listOpen(todos))[0];
  const suggestion = await addSuggestion(todos, { todoId: todo.id, kind: "complete" });
  if (!suggestion) throw new Error("proposal was not stored");

  __setInboxDb({ query: () => Promise.reject(new Error("inbox down")) });
  await expect(acceptSuggestion(todos, suggestion.id)).rejects.toBeInstanceOf(StatusChangeError);
  expect((await getTodo(todos, todo.id))?.status).toBe("open");
  expect(await listSuggestions(todos)).toHaveLength(1);

  __setInboxDb(inbox);
  await acceptSuggestion(todos, suggestion.id);
  expect((await getTodo(todos, todo.id))?.status).toBe("done");
  const { rows } = await inbox.query<{ status: string }>(
    `SELECT status FROM items WHERE dedupe_key = 'msg-accept'`,
  );
  expect(rows.map((row) => row.status)).toEqual(["done"]);
  await syncEmail(todos, inbox, NOW);
  expect(await listOpen(todos)).toHaveLength(0);
});
