import { afterEach, beforeEach, expect, test } from "vitest";
import { createTodo, findBySourceLink, listBySource } from "@/lib/todos";
import { makeTestDb, resetDb } from "../../../../test/db";
import { POST } from "./route";

/**
 * Intent: the task goal. finance-manager files one dated todo per card bill
 * through this route, and a repeat never reopens a bill already marked done.
 */

const KEY = "bills-secret";

function post(body: unknown, bearer: string | null = KEY) {
  return POST(
    new Request("http://test/api/bills", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
      },
      body: JSON.stringify(body),
    }),
  );
}

const TRUST = {
  key: "trust-2027-01",
  title: "Pay Trust card by Fri 1 Jan",
  dueDate: "2027-01-01",
};

beforeEach(() => {
  process.env.CARD_BILLS_KEY = KEY;
});

afterEach(() => {
  delete process.env.CARD_BILLS_KEY;
  resetDb();
});

test("a missing or wrong key answers 401 and writes nothing", async () => {
  const db = await makeTestDb();
  expect((await post(TRUST, null)).status).toBe(401);
  expect((await post(TRUST, "wrong")).status).toBe(401);
  delete process.env.CARD_BILLS_KEY;
  expect((await post(TRUST, "")).status).toBe(401);
  expect(await listBySource(db, "bill")).toHaveLength(0);
});

test("a request with the key creates one dated bill todo, and the same request again changes nothing", async () => {
  const db = await makeTestDb();
  const first = await post(TRUST);
  expect(first.status).toBe(201);
  const [created] = await listBySource(db, "bill");
  expect(created).toMatchObject({
    title: "Pay Trust card by Fri 1 Jan",
    dueDate: "2027-01-01",
    sourceLink: "trust-2027-01",
    status: "open",
  });

  const again = await post(TRUST);
  expect(again.status).toBe(200);
  expect(await again.json()).toEqual({ result: "unchanged" });
  const rows = await listBySource(db, "bill");
  expect(rows).toHaveLength(1);
  expect(rows[0]).toEqual(created);
});

test("a repeat with a new title and date updates the open todo only", async () => {
  const db = await makeTestDb();
  await post(TRUST);
  const res = await post({
    ...TRUST,
    title: "Pay Trust card S$120.00 by Fri 1 Jan",
    dueDate: "2027-01-02",
  });
  expect(await res.json()).toEqual({ result: "updated" });
  const rows = await listBySource(db, "bill");
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    title: "Pay Trust card S$120.00 by Fri 1 Jan",
    dueDate: "2027-01-02",
    source: "bill",
    status: "open",
  });
});

test("a done bill is not reopened or edited by a repeat", async () => {
  const db = await makeTestDb();
  await post(TRUST);
  await db.query(`UPDATE todos SET status = 'done' WHERE source_link = $1`, [TRUST.key]);
  const res = await post({ ...TRUST, title: "Changed", dueDate: "2027-02-01" });
  expect(await res.json()).toEqual({ result: "unchanged" });
  expect(await findBySourceLink(db, "bill", TRUST.key)).toMatchObject({
    status: "done",
    title: TRUST.title,
    dueDate: TRUST.dueDate,
  });
});

test("a bill key does not collide with another source's link", async () => {
  const db = await makeTestDb();
  await createTodo(db, { title: "other", source: "chore", sourceLink: TRUST.key });
  expect((await post(TRUST)).status).toBe(201);
  expect((await post({ ...TRUST, title: "Changed", dueDate: "2027-02-01" })).status).toBe(200);
  expect(await listBySource(db, "bill")).toMatchObject([{ title: "Changed" }]);
  expect(await listBySource(db, "chore")).toMatchObject([
    { title: "other", dueDate: null },
  ]);
});

test("a body without a key, a title or a real date answers 400", async () => {
  const db = await makeTestDb();
  for (const bad of [
    { ...TRUST, key: " " },
    { ...TRUST, title: "" },
    { ...TRUST, dueDate: "2027-02-30" },
    { ...TRUST, dueDate: "1 Jan" },
    null,
  ]) {
    expect((await post(bad)).status).toBe(400);
  }
  expect(await listBySource(db, "bill")).toHaveLength(0);
});
