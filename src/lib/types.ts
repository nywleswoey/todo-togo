/**
 * Client-safe shared types. No `server-only` import here — both server data
 * access and client components import this module.
 */

export const TODO_STATUSES = ["open", "done", "archived"] as const;
export type TodoStatus = (typeof TODO_STATUSES)[number];

/** Assistant-set. Capture and the tap editor do not choose it. */
export const TODO_PRIORITIES = ["high", "normal", "low"] as const;
export type TodoPriority = (typeof TODO_PRIORITIES)[number];

export const TODO_SOURCES = [
  "voice",
  "tap",
  "email",
  "chore",
  "calendar",
  "claude",
  "bill",
] as const;
export type TodoSource = (typeof TODO_SOURCES)[number];

/** A proposal that stays until it is tapped. Ranking, moves and merges are not proposals. */
export const SUGGESTION_KINDS = ["complete", "delete"] as const;
export type SuggestionKind = (typeof SUGGESTION_KINDS)[number];

/** A chore schedule. weekday is 0=Sunday .. 6=Saturday. day is the day of the month. */
export type Recurrence =
  | { freq: "daily" }
  | { freq: "weekly"; weekday: number }
  | { freq: "monthly"; day: number }
  | { freq: "yearly"; month: number; day: number };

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
  /** Sender and one-line reason for an email todo. Null for other sources. */
  sourceDetail: string | null;
  /** Https address of the email in its mail app. Null for other sources and Outlook. */
  sourceUrl: string | null;
  /** Set only for a chore that comes back on a schedule. */
  recurrence: Recurrence | null;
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

export type AssistantDeliveryKind = "plan" | "brief" | "nudge" | "checkin";

/** JSON body of a Web Push. The service worker shows it; it does not decide policy. */
export interface PushPayload {
  kind: Exclude<AssistantDeliveryKind, "plan">;
  title: string;
  body: string;
  url: "/today";
  todoId?: string;
  /** Done and Snooze. The phone drops them when it cannot show two buttons. */
  actions?: Array<"done" | "snooze">;
}
