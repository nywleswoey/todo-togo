import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { makeTestDb, resetDb } from "../../../../test/db";
import { jsonRecord } from "../../../../test/json";
import { listOpen } from "@/lib/todos";
import { getDb } from "@/lib/db";
import { uploadCapture } from "@/lib/api";
import { config } from "@/lib/config";
import { POST } from "./route";

/**
 * The Gemini seam is NOT mocked here — the real @google/genai client runs
 * against a stubbed Google endpoint, so these tests cover the actual wire call
 * (which model, which config) and what an operator sees when it fails.
 *
 * The production incident this reproduces: a 429 RESOURCE_EXHAUSTED from
 * Gemini surfaced as an empty-bodied 502 in the Vercel logs and a bare
 * "capture_failed" in PostHog.
 */

const GOOGLE = "generativelanguage.googleapis.com";

/** The exact error body Google returns when the free-tier quota is zeroed. */
const QUOTA_429 = {
  error: {
    code: 429,
    message:
      "You exceeded your current quota, please check your plan and billing details. " +
      "quota_metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, " +
      "quota_id: GenerateRequestsPerDayPerProjectPerModel-FreeTier, limit: 0",
    status: "RESOURCE_EXHAUSTED",
  },
};

/** A well-formed model reply in the INTENT_SCHEMA shape. */
const MODEL_OK = {
  candidates: [
    {
      content: {
        role: "model",
        parts: [
          {
            text: JSON.stringify({
              intent: "capture",
              transcript: "buy milk tomorrow",
              captures: [{ title: "buy milk", due_date: "2026-07-27" }],
            }),
          },
        ],
      },
      finishReason: "STOP",
    },
  ],
};

interface SeenCall {
  url: string;
  body: Record<string, unknown>;
}

const seen: SeenCall[] = [];

/**
 * Stand in for both network hops the voice path makes: the browser's POST to
 * /api/capture (routed straight into the route handler) and the server's call
 * out to Google.
 */
function stubFetch(google: { status: number; body: unknown }) {
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = input instanceof Request ? input.url : input.toString();

      if (url.includes(GOOGLE)) {
        const body = init?.body ?? "{}";
        if (typeof body !== "string") {
          throw new Error(`unexpected Google request body: ${typeof body}`);
        }
        seen.push({ url, body: jsonRecord(JSON.parse(body)) });
        return new Response(JSON.stringify(google.body), {
          status: google.status,
          headers: { "content-type": "application/json" },
        });
      }

      if (url.includes("/api/capture")) {
        return POST(
          new Request("http://test/api/capture", {
            method: "POST",
            body: init?.body as BodyInit,
          }),
        );
      }

      throw new Error(`unexpected fetch: ${url}`);
    },
  );
}

function clip(): Blob {
  return new Blob([new Uint8Array([1, 2, 3])], { type: "audio/webm" });
}

beforeEach(async () => {
  await makeTestDb();
  seen.length = 0;
  process.env.GEMINI_API_KEY = "test-key";
  delete process.env.GEMINI_MODEL;
  delete process.env.GEMINI_THINKING_LEVEL;
});

afterEach(() => {
  resetDb();
  vi.unstubAllGlobals();
  delete process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_MODEL;
  delete process.env.GEMINI_THINKING_LEVEL;
});

test("the voice path calls the default Flash-Lite model at the minimum thinking level", async () => {
  stubFetch({ status: 200, body: MODEL_OK });

  const result = await uploadCapture(clip());

  // With GEMINI_MODEL and GEMINI_THINKING_LEVEL unset, the defaults are what
  // goes on the wire.
  expect(config.geminiModel).toBe("gemini-flash-lite-latest");
  expect(seen).toHaveLength(1);
  expect(seen[0].url).toContain(
    `models/${config.geminiModel}:generateContent`,
  );
  const cfg = seen[0].body.generationConfig as Record<string, unknown>;
  // Never `thinkingBudget: 0` — gemini-flash-lite-latest now resolves to a
  // thinking-required model that 400s on a zero budget, which killed every
  // capture in production. MINIMAL is the accepted floor.
  expect(cfg.thinkingConfig).toEqual({ thinkingLevel: "MINIMAL" });
  expect(cfg.responseMimeType).toBe("application/json");
  expect(cfg.responseSchema).toBeTruthy();

  // …and the capture still lands end-to-end on the new model.
  expect(result.intent).toBe("capture");
  expect((await listOpen(getDb())).map((t) => t.title)).toEqual(["buy milk"]);
});

test("GEMINI_MODEL pins the model that goes on the wire", async () => {
  process.env.GEMINI_MODEL = "gemini-flash-lite-latest-pinned";
  stubFetch({ status: 200, body: MODEL_OK });

  await uploadCapture(clip());

  expect(seen).toHaveLength(1);
  expect(seen[0].url).toContain(
    "models/gemini-flash-lite-latest-pinned:generateContent",
  );
});

test("a blank GEMINI_MODEL falls back to the default instead of models/:generateContent", async () => {
  process.env.GEMINI_MODEL = "   ";
  stubFetch({ status: 200, body: MODEL_OK });

  await uploadCapture(clip());

  expect(seen).toHaveLength(1);
  expect(seen[0].url).toContain("models/gemini-flash-lite-latest:generateContent");
});

test("GEMINI_THINKING_LEVEL pins the thinking level that goes on the wire", async () => {
  // The escape hatch for a pinned model whose supported levels start at low.
  process.env.GEMINI_THINKING_LEVEL = "low";
  stubFetch({ status: 200, body: MODEL_OK });

  await uploadCapture(clip());

  expect(seen).toHaveLength(1);
  const cfg = seen[0].body.generationConfig as Record<string, unknown>;
  expect(cfg.thinkingConfig).toEqual({ thinkingLevel: "LOW" });
});

test("a blank GEMINI_THINKING_LEVEL falls back to the MINIMAL default", async () => {
  process.env.GEMINI_THINKING_LEVEL = "   ";
  stubFetch({ status: 200, body: MODEL_OK });

  await uploadCapture(clip());

  expect(seen).toHaveLength(1);
  const cfg = seen[0].body.generationConfig as Record<string, unknown>;
  expect(cfg.thinkingConfig).toEqual({ thinkingLevel: "MINIMAL" });
});

test("an unsupported GEMINI_THINKING_LEVEL fails before anything reaches Google", async () => {
  process.env.GEMINI_THINKING_LEVEL = "none";
  stubFetch({ status: 200, body: MODEL_OK });
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});

  await expect(uploadCapture(clip())).rejects.toThrow(/capture_failed \(502\)/);

  // No request at all — the typo is caught here, not as an opaque 400 from Google.
  expect(seen).toHaveLength(0);
  const [, err] = logged.mock.calls[0] as unknown[];
  expect(String((err as Error).message)).toMatch(
    /Invalid GEMINI_THINKING_LEVEL: none/,
  );
  expect(await listOpen(getDb())).toEqual([]);

  logged.mockRestore();
});

test("a 429 quota error is logged server-side and carried into the client exception", async () => {
  stubFetch({ status: 429, body: QUOTA_429 });
  const logged = vi.spyOn(console, "error");

  await expect(uploadCapture(clip())).rejects.toThrow(/capture_failed \(502\)/);

  // Server side: the real Gemini error reaches the Vercel function logs.
  expect(logged).toHaveBeenCalledOnce();
  const [prefix, err] = logged.mock.calls[0] as unknown[];
  expect(prefix).toBe("[capture] interpretAudio failed:");
  expect(String((err as Error).message)).toMatch(/RESOURCE_EXHAUSTED/);

  // Client side: the message PostHog captures names the quota failure instead
  // of a bare "capture_failed".
  const clientError = await uploadCapture(clip()).catch((e: unknown) => e);
  expect(clientError).toBeInstanceOf(Error);
  const clientMessage = (clientError as Error).message;
  // CAPTURE_ERROR_LOG=1 prints the exact message PostHog would capture.
  if (process.env.CAPTURE_ERROR_LOG) {
    console.log("posthog.captureException message:", clientMessage);
  }
  expect(clientMessage).toMatch(/RESOURCE_EXHAUSTED/);
  expect(clientMessage).toMatch(/limit: 0/);

  // A failed transcription still writes nothing.
  expect(await listOpen(getDb())).toEqual([]);

  logged.mockRestore();
});
