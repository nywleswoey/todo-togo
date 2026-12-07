import { afterEach, beforeEach, expect, test } from "vitest";
import { makeTestDb, resetDb } from "../../test/db";
import { GET as getTodos, POST as postTodo } from "@/app/api/todos/route";
import { PATCH } from "@/app/api/todos/[id]/route";
import { GET as getToday } from "@/app/api/today/route";
import { config } from "./config";
import { todayInTz } from "./date";
import { addSuggestion } from "./suggestions";
import { createTodo } from "./todos";
import { parseTodayResponse, parseTodoEnvelope, parseTodoList } from "./parse-api";
import { getDb } from "./db";
import { isRecord } from "./is-record";
import { TODO_SOURCES } from "./types";

// Intent: the client parsers must accept everything the real routes send
// today (TOT-67 client-parsers: a stricter parser would empty the list).

beforeEach(async () => {
  await makeTestDb();
});
afterEach(() => resetDb());

function json(method: string, body: unknown): Request {
  return new Request("http://test", {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function listedTodos() {
  const body: unknown = await (await getTodos()).json();
  return parseTodoList(isRecord(body) ? body.todos : undefined);
}

async function seedEachSource() {
  const db = getDb();
  const today = todayInTz(config.serverTz);
  for (const source of TODO_SOURCES) {
    await createTodo(db, {
      title: `from ${source}`,
      source,
      dueDate: today,
      ...(source === "email"
        ? { sourceLink: "email:abc", sourceDetail: "Sam: reply about the quote" }
        : {}),
      ...(source === "chore"
        ? { sourceLink: "chore:water plants", recurrence: { freq: "weekly" as const, weekday: 2 } }
        : {}),
    });
  }
}

test("GET /api/todos parses with a todo of every source, a chore and an email todo", async () => {
  await seedEachSource();
  const todos = await listedTodos();
  expect(todos.map((t) => t.source).sort()).toEqual([...TODO_SOURCES].sort());
  expect(todos.find((t) => t.source === "chore")?.recurrence).toEqual({ freq: "weekly", weekday: 2 });
  expect(todos.find((t) => t.source === "email")?.sourceDetail).toBe("Sam: reply about the quote");
});

test("POST then PATCH /api/todos responses parse", async () => {
  const created = parseTodoEnvelope(
    await (await postTodo(json("POST", { title: "buy milk", dueDate: "2026-12-08" }))).json(),
  );
  expect(created).toMatchObject({ title: "buy milk", dueDate: "2026-12-08", source: "tap" });

  const edited = parseTodoEnvelope(
    await (
      await PATCH(json("PATCH", { title: "buy oat milk", status: "done" }), {
        params: Promise.resolve({ id: created.id }),
      })
    ).json(),
  );
  expect(edited).toMatchObject({ title: "buy oat milk", status: "done" });
});

test("GET /api/today parses its todos and a suggestion", async () => {
  await seedEachSource();
  const first = (await listedTodos())[0];
  if (!first) throw new Error("seed produced no todos");
  await addSuggestion(getDb(), { todoId: first.id, kind: "complete" });
  const today = parseTodayResponse(await (await getToday()).json());
  expect(today.todos).toHaveLength(TODO_SOURCES.length);
  expect(today.suggestions.map(({ todoId, kind, title }) => ({ todoId, kind, title }))).toEqual([
    { todoId: first.id, kind: "complete", title: first.title },
  ]);
});
