import type { PushPayload } from "./types";

/**
 * Chrome on Android shows two action buttons. A phone that reports fewer gets
 * no buttons, and the notification opens Today instead.
 */
export function nudgeActions(
  maxActions: number | null,
): PushPayload["actions"] | undefined {
  if (maxActions !== null && maxActions < 2) return undefined;
  return ["done", "snooze"];
}
