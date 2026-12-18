import { afterAll, beforeAll, expect, test } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { listBySource, setStatus } from "@/lib/todos";
import type { Todo } from "@/lib/types";
import { makeTestDb, resetDb } from "../../../../test/db";
import { POST } from "./route";

/**
 * Intent: the plan's two every-case rules for POST /api/bills.
 * 1. Only a request carrying the configured CARD_BILLS_KEY writes, and none
 *    writes when that key is unset or empty.
 * 2. In any order of sends and Done, reopen or archive taps, a key has at most
 *    one todo, and a send never edits or reopens a todo that is not open.
 * Bounded check: every case below, on the real route over PGlite.
 */

let db: PGlite;
beforeAll(async () => {
  db = await makeTestDb();
});
afterAll(() => {
  delete process.env.CARD_BILLS_KEY;
  resetDb();
});

function send(key: string, title: string, dueDate: string, authorization?: string) {
  return POST(
    new Request("http://test/api/bills", {
      method: "POST",
      headers: authorization ? { authorization } : {},
      body: JSON.stringify({ key, title, dueDate }),
    }),
  );
}

test("only the exact configured key writes: checked over these header shapes against every secret state", async () => {
  const secretStates = [undefined, "", "s3cret"];
  let n = 0;
  for (const secret of secretStates) {
    for (const header of [
      undefined,
      "",
      "Bearer ",
      "Bearer wrong",
      "Bearer s3cret",
      "bearer s3cret",
      "Basic s3cret",
      "s3cret",
      "Bearer S3CRET",
      "Bearer s3cre",
      "Bearer s3cretX",
    ]) {
      if (secret === undefined) delete process.env.CARD_BILLS_KEY;
      else process.env.CARD_BILLS_KEY = secret;
      const key = `auth-${(n += 1)}`;
      const res = await send(key, "Pay", "2027-01-01", header);
      const mayWrite = secret === "s3cret" && header === "Bearer s3cret";
      expect(res.status, `${secret} / ${header}`).toBe(mayWrite ? 201 : 401);
      expect(await listBySource(db, "bill").then((r) => r.some((t) => t.sourceLink === key))).toBe(mayWrite);
    }
  }
});

type Event = "send-a" | "send-a-changed" | "send-b" | "done" | "reopen" | "archive";
const EVENTS: Event[] = ["send-a", "send-a-changed", "send-b", "done", "reopen", "archive"];

function* sequences(max: number): Generator<Event[]> {
  let level: Event[][] = [[]];
  for (let len = 1; len <= max; len += 1) {
    level = level.flatMap((prefix) => EVENTS.map((e) => [...prefix, e]));
    yield* level;
  }
}

test("one todo per key, and a send never edits or reopens a todo that is not open: every sequence of up to 4 events", async () => {
  process.env.CARD_BILLS_KEY = "s3cret";
  const auth = "Bearer s3cret";
  const payload = {
    a: { title: "Pay A", dueDate: "2027-01-01" },
    "a-changed": { title: "Pay A S$9", dueDate: "2027-01-02" },
    b: { title: "Pay B", dueDate: "2027-03-01" },
  };
  let run = 0;
  for (const seq of sequences(4)) {
    run += 1;
    // Keeps every read at two rows or fewer, so run time grows linearly with the sequence count.
    await db.query("DELETE FROM todos WHERE source = 'bill'");
    const keyA = `seq-${run}-a`;
    const keyB = `seq-${run}-b`;
    // What each key must look like, worked out from the rule alone.
    const want: Record<string, { status: Todo["status"]; title: string; dueDate: string } | undefined> = {};
    const apply = async (key: string, p: { title: string; dueDate: string }) => {
      await send(key, p.title, p.dueDate, auth);
      const cur = want[key];
      if (!cur) want[key] = { status: "open", ...p };
      else if (cur.status === "open") want[key] = { status: "open", ...p };
    };
    const tap = async (status: Todo["status"]) => {
      const existing = (await listBySource(db, "bill")).find((t) => t.sourceLink === keyA);
      if (!existing) return;
      await setStatus(db, existing.id, status);
      want[keyA] = { ...want[keyA]!, status };
    };
    for (const e of seq) {
      if (e === "send-a") await apply(keyA, payload.a);
      else if (e === "send-a-changed") await apply(keyA, payload["a-changed"]);
      else if (e === "send-b") await apply(keyB, payload.b);
      else if (e === "done") await tap("done");
      else if (e === "reopen") await tap("open");
      else await tap("archived");
    }
    const rows = (await listBySource(db, "bill")).filter((t) =>
      [keyA, keyB].includes(t.sourceLink ?? ""),
    );
    for (const key of [keyA, keyB]) {
      const mine = rows.filter((t) => t.sourceLink === key);
      const expected = want[key];
      expect(mine.length, `${seq.join(",")} ${key}`).toBe(expected ? 1 : 0);
      if (expected) expect(mine[0], `${seq.join(",")} ${key}`).toMatchObject(expected);
    }
  }
  expect(run).toBe(6 + 36 + 216 + 1296);
});
