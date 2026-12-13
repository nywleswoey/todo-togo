import { expect, test } from "vitest";
import { applyAssistantPlan, parseAssistantPlan, type ModelPlan } from "./assistant-plan";
import type { Todo } from "./types";

const TODAY = "2026-08-04";
const CLINIC = "11111111-1111-4111-8111-111111111111";
const CLINIC_DUP = "22222222-2222-4222-8222-222222222222";
const PASSPORT = "33333333-3333-4333-8333-333333333333";
const REPORT = "44444444-4444-4444-8444-444444444444";
const RENT = "55555555-5555-4555-8555-555555555555";

function todo(partial: Pick<Todo, "id" | "title"> & Partial<Todo>): Todo {
  return {
    status: "open",
    dueDate: null,
    sourceTranscript: null,
    priority: "normal",
    timeOfDay: null,
    snoozedUntil: null,
    source: "voice",
    sourceLink: null,
    sourceDetail: null,
    sourceUrl: null,
    recurrence: null,
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-01T00:00:00.000Z",
    ...partial,
  };
}

const model: ModelPlan = {
  ranks: [
    { id: CLINIC, priority: "high" },
    { id: PASSPORT, priority: "low" },
  ],
  picks: [CLINIC],
  moves: [{ id: PASSPORT, dueDate: "2026-08-05" }],
  merges: [{ keepId: CLINIC, dropId: CLINIC_DUP }],
  suggestComplete: [REPORT],
  suggestDelete: [PASSPORT],
};

test("the pass ranks, moves overdue items and merges, and does not done or delete", () => {
  const todos = [
    todo({ id: CLINIC, title: "Call the clinic", dueDate: TODAY, timeOfDay: "14:00", createdAt: "2026-08-01T00:00:00.000Z" }),
    todo({ id: CLINIC_DUP, title: "Call the clinic", createdAt: "2026-08-02T00:00:00.000Z" }),
    todo({ id: PASSPORT, title: "Passport", dueDate: "2026-08-01" }),
    todo({ id: REPORT, title: "Finish report", dueDate: "2026-08-10" }),
    todo({ id: RENT, title: "Pay rent", dueDate: "2026-08-02" }),
  ];
  const applied = applyAssistantPlan(todos, TODAY, model);
  const archived = applied.patches.filter((patch) => patch.status === "archived").map((patch) => patch.id);

  expect(archived).toEqual([CLINIC_DUP]);
  expect(applied.patches.every((patch) => patch.status === undefined || patch.status === "archived")).toBe(true);
  expect(applied.patches.some((patch) => patch.id === PASSPORT && patch.dueDate === "2026-08-05")).toBe(true);
  expect(applied.patches.some((patch) => patch.id === RENT && patch.dueDate === TODAY)).toBe(true);
  expect(applied.patches.some((patch) => patch.id === CLINIC && patch.priority === "high")).toBe(true);
  expect(applied.suggestions).toEqual([
    { todoId: REPORT, kind: "complete" },
    { todoId: PASSPORT, kind: "delete" },
  ]);
  expect(applied.picks).toContain(CLINIC);
  expect(applied.picks).toContain(RENT);
  expect(applied.picks).not.toContain(PASSPORT);
});

test("dates stay unless the todo is overdue", () => {
  const timed = "66666666-6666-4666-8666-666666666666";
  const second = "77777777-7777-4777-8777-777777777777";
  const third = "88888888-8888-4888-8888-888888888888";
  const fourth = "99999999-9999-4999-8999-999999999999";
  const nextWeek = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const todos = [
    todo({ id: timed, title: "Dentist", dueDate: TODAY, timeOfDay: "15:00" }),
    todo({ id: second, title: "Library", dueDate: TODAY }),
    todo({ id: third, title: "Groceries", dueDate: TODAY }),
    todo({ id: fourth, title: "Mail", dueDate: TODAY }),
    todo({ id: nextWeek, title: "Passport", dueDate: "2026-08-11" }),
  ];
  const applied = applyAssistantPlan(todos, TODAY, {
    ranks: [],
    picks: [nextWeek, timed, second, third],
    moves: [
      { id: timed, dueDate: "2026-08-05" },
      { id: nextWeek, dueDate: TODAY },
    ],
    merges: [],
    suggestComplete: [],
    suggestDelete: [],
  });
  const dated = applied.patches.filter((patch) => patch.dueDate !== undefined || patch.timeOfDay !== undefined);
  expect(dated).toEqual([]);
  expect(applied.picks).toEqual([nextWeek, timed, second]);
});

test("a model reply that is not a plan is ignored", () => {
  expect(parseAssistantPlan("not json")).toBeNull();
  expect(parseAssistantPlan({ picks: [CLINIC], ranks: [{ id: CLINIC, priority: "urgent" }] })?.ranks).toEqual([]);
});
