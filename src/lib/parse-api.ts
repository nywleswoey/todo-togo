/**
 * Parsers for the JSON the app's own endpoints send. The client reads each
 * response as `unknown` and parses it once here. A missing field or an unknown
 * enum value throws; an unrecognized recurrence and an absent capture command
 * read as null, as the server never treats them as required.
 * Client-safe (no server-only).
 */
import type { CaptureResponse } from "./capture-result";
import { CONFIDENCES, INTENTS, type Candidate } from "./intent";
import { isRecord } from "./is-record";
import {
  SUGGESTION_KINDS,
  TODO_PRIORITIES,
  TODO_SOURCES,
  TODO_STATUSES,
  type Recurrence,
  type SuggestionKind,
  type Todo,
} from "./types";

interface TodaySuggestion {
  id: string;
  todoId: string;
  kind: SuggestionKind;
  title: string;
}

export interface TodayResponse {
  date: string;
  todos: Todo[];
  suggestions: TodaySuggestion[];
}

function fail(what: string): never {
  throw new Error(`Unexpected ${what} in server response`);
}

function str(value: unknown, what: string): string {
  return typeof value === "string" ? value : fail(what);
}

function strOrNull(value: unknown, what: string): string | null {
  return value === null ? null : str(value, what);
}

function oneOf<T extends string>(
  value: unknown,
  allowed: readonly T[],
  what: string,
): T {
  return allowed.find((option) => option === value) ?? fail(what);
}

function list(value: unknown, what: string): unknown[] {
  return Array.isArray(value) ? value : fail(what);
}

function record(value: unknown, what: string): Record<string, unknown> {
  return isRecord(value) ? value : fail(what);
}

/** Lenient on purpose: an unrecognized recurrence reads as null, not an error. */
function parseRecurrence(value: unknown): Recurrence | null {
  if (!isRecord(value)) return null;
  const { freq, weekday, month, day } = value;
  if (freq === "daily") return { freq };
  if (freq === "weekly" && typeof weekday === "number") return { freq, weekday };
  if (freq === "monthly" && typeof day === "number") return { freq, day };
  if (freq === "yearly" && typeof month === "number" && typeof day === "number") {
    return { freq, month, day };
  }
  return null;
}

function parseTodo(value: unknown): Todo {
  const t = record(value, "todo");
  return {
    id: str(t.id, "todo id"),
    title: str(t.title, "todo title"),
    status: oneOf(t.status, TODO_STATUSES, "todo status"),
    dueDate: strOrNull(t.dueDate, "todo dueDate"),
    sourceTranscript: strOrNull(t.sourceTranscript, "todo sourceTranscript"),
    priority: oneOf(t.priority, TODO_PRIORITIES, "todo priority"),
    timeOfDay: strOrNull(t.timeOfDay, "todo timeOfDay"),
    snoozedUntil: strOrNull(t.snoozedUntil, "todo snoozedUntil"),
    source: oneOf(t.source, TODO_SOURCES, "todo source"),
    sourceLink: strOrNull(t.sourceLink, "todo sourceLink"),
    sourceDetail: strOrNull(t.sourceDetail, "todo sourceDetail"),
    sourceUrl: strOrNull(t.sourceUrl, "todo sourceUrl"),
    recurrence: parseRecurrence(t.recurrence),
    createdAt: str(t.createdAt, "todo createdAt"),
    updatedAt: str(t.updatedAt, "todo updatedAt"),
  };
}

function parseTodoList(value: unknown): Todo[] {
  return list(value, "todos").map(parseTodo);
}

export function parseTodosEnvelope(value: unknown): Todo[] {
  return parseTodoList(record(value, "todos response").todos);
}

function parseCandidate(value: unknown): Candidate {
  const c = record(value, "candidate");
  return {
    id: str(c.id, "candidate id"),
    title: str(c.title, "candidate title"),
    confidence: oneOf(c.confidence, CONFIDENCES, "candidate confidence"),
  };
}

export function parseCaptureResponse(value: unknown): CaptureResponse {
  const r = record(value, "capture response");
  let command: CaptureResponse["command"] = null;
  if (r.command !== null && r.command !== undefined) {
    const c = record(r.command, "capture command");
    command = {
      action: oneOf(c.action, ["complete"], "capture command action"),
      targetPhrase: str(c.targetPhrase, "capture targetPhrase"),
      candidates: list(c.candidates, "capture candidates").map(parseCandidate),
    };
  }
  return {
    intent: oneOf(r.intent, INTENTS, "capture intent"),
    transcript: str(r.transcript, "capture transcript"),
    created: parseTodoList(r.created),
    command,
  };
}

function parseSuggestion(value: unknown): TodaySuggestion {
  const s = record(value, "suggestion");
  return {
    id: str(s.id, "suggestion id"),
    todoId: str(s.todoId, "suggestion todoId"),
    kind: oneOf(s.kind, SUGGESTION_KINDS, "suggestion kind"),
    title: str(s.title, "suggestion title"),
  };
}

export function parseTodayResponse(value: unknown): TodayResponse {
  const r = record(value, "today response");
  return {
    date: str(r.date, "today date"),
    todos: parseTodoList(r.todos),
    suggestions: list(r.suggestions, "today suggestions").map(parseSuggestion),
  };
}

export function parseTodoEnvelope(value: unknown): Todo {
  return parseTodo(record(value, "todo response").todo);
}

export function parsePublicKey(value: unknown): string | null {
  const key = isRecord(value) ? value.publicKey : undefined;
  return typeof key === "string" && key ? key : null;
}
