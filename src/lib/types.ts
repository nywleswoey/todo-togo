/**
 * Client-safe shared types. No `server-only` import here — both server data
 * access and client components import this module.
 */

export type TodoStatus = "open" | "done" | "archived";

/** Assistant-set. Capture and the tap editor do not choose it. */
export type TodoPriority = "high" | "normal" | "low";

export type TodoSource =
  | "voice"
  | "tap"
  | "email"
  | "chore"
  | "calendar"
  | "claude";

/** A proposal that stays until it is tapped. Ranking, moves and merges are not proposals. */
export type SuggestionKind = "complete" | "delete";

export interface Todo {
  id: string;
  title: string;
  status: TodoStatus;
  /** Date-only, `YYYY-MM-DD`, or null when undated. */
  dueDate: string | null;
  /** Raw utterance this todo was parsed from; null for tap-created todos. */
  sourceTranscript: string | null;
  priority: TodoPriority;
  /** 24-hour `HH:MM`, or null when the todo has no time of day. */
  timeOfDay: string | null;
  /** First day it is no longer snoozed, `YYYY-MM-DD`, or null. */
  snoozedUntil: string | null;
  source: TodoSource;
  /** Stable id or URL of the email, event or other row this todo came from. */
  sourceLink: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Suggestion {
  id: string;
  todoId: string;
  kind: SuggestionKind;
  createdAt: string;
}

/** Chrome PushSubscription.toJSON(), parsed once at the save boundary. */
export interface PushSubscription {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  /** Epoch milliseconds, or null when the browser omits expirationTime. */
  expirationTime: number | null;
  createdAt: string;
}
