import { expect, test } from "vitest";
import { parseCaptureResponse, parsePublicKey, parseTodayResponse } from "./parse-api";

// Shapes the server sends today: Todo from toTodo() in todos.ts, the capture
// payload from processCapture(), and /api/today from its route.
const todo = {
  id: "t1",
  title: "Water plants",
  status: "open",
  dueDate: "2026-12-08",
  sourceTranscript: null,
  priority: "normal",
  timeOfDay: null,
  snoozedUntil: null,
  source: "chore",
  sourceLink: "chore:water plants",
  sourceDetail: null,
  sourceUrl: null,
  recurrence: { freq: "weekly", weekday: 2 },
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
};

test("a capture response with created todos and a null command parses", () => {
  const parsed = parseCaptureResponse({
    intent: "capture",
    transcript: "water plants every tuesday",
    created: [todo],
    command: null,
  });
  expect(parsed.created[0]?.recurrence).toEqual({ freq: "weekly", weekday: 2 });
  expect(parsed.command).toBeNull();
});

test("a command response keeps its candidates", () => {
  const parsed = parseCaptureResponse({
    intent: "command",
    transcript: "done with plants",
    created: [],
    command: {
      action: "complete",
      targetPhrase: "plants",
      candidates: [{ id: "t1", title: "Water plants", confidence: "high" }],
    },
  });
  expect(parsed.command?.candidates).toEqual([
    { id: "t1", title: "Water plants", confidence: "high" },
  ]);
});

test("the today response parses todos and suggestions", () => {
  const parsed = parseTodayResponse({
    date: "2026-12-07",
    todos: [todo],
    suggestions: [{ id: "s1", todoId: "t1", kind: "complete", createdAt: "x", title: "Water plants" }],
  });
  expect(parsed.suggestions).toEqual([
    { id: "s1", todoId: "t1", kind: "complete", title: "Water plants" },
  ]);
});

test("a malformed todo throws instead of yielding a partial list", () => {
  expect(() => parseTodayResponse({ date: "d", todos: [{ id: 1 }], suggestions: [] })).toThrow();
});

test("the public key read rejects a missing or empty key", () => {
  expect(parsePublicKey({ publicKey: "BKey" })).toBe("BKey");
  expect(parsePublicKey({ publicKey: "" })).toBeNull();
  expect(parsePublicKey(null)).toBeNull();
});
