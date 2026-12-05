import { expect, test } from "vitest";
import { POST } from "./route";

test("the assistant tick stays locked without its bearer secret", async () => {
  const previous = process.env.ASSISTANT_CRON_SECRET;
  process.env.ASSISTANT_CRON_SECRET = "tick-secret";
  try {
    const missing = await POST(new Request("http://localhost/api/assistant/tick", { method: "POST" }));
    const wrong = await POST(
      new Request("http://localhost/api/assistant/tick", {
        method: "POST",
        headers: { authorization: "Bearer other-secret" },
      }),
    );
    expect(missing.status).toBe(401);
    expect(wrong.status).toBe(401);
  } finally {
    if (previous === undefined) delete process.env.ASSISTANT_CRON_SECRET;
    else process.env.ASSISTANT_CRON_SECRET = previous;
  }
});
