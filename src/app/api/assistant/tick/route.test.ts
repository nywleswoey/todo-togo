import { afterEach, expect, test } from "vitest";
import { makeTestDb, resetDb } from "../../../../../test/db";
import { POST } from "./route";

/** Intent: the task goal. The tick reads the one secret Vercel's schedule sends, CRON_SECRET. */

afterEach(() => {
  delete process.env.CRON_SECRET;
  resetDb();
});

test("the assistant tick stays locked without CRON_SECRET's bearer and runs with it", async () => {
  process.env.CRON_SECRET = "tick-secret";
  await makeTestDb();
  const missing = await POST(new Request("http://localhost/api/assistant/tick", { method: "POST" }));
  const wrong = await POST(
    new Request("http://localhost/api/assistant/tick", {
      method: "POST",
      headers: { authorization: "Bearer other-secret" },
    }),
  );
  const matching = await POST(
    new Request("http://localhost/api/assistant/tick", {
      method: "POST",
      headers: { authorization: "Bearer tick-secret" },
    }),
  );
  expect(missing.status).toBe(401);
  expect(wrong.status).toBe(401);
  expect(matching.status).toBe(200);
});
