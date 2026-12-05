/**
 * Client-safe date helpers for displaying date-only (`YYYY-MM-DD`) due dates.
 * No server-only import — used in client components.
 */

/** Parse `YYYY-MM-DD` into a local Date at noon (avoids TZ-edge day shifts). */
function parseDateOnly(s: string): Date {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d, 12, 0, 0, 0);
}

/** Date and time of an instant in an IANA timezone. */
export function zonedClock(
  instant: Date,
  timeZone: string,
): { date: string; time: string } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(instant);
  const get = (type: string) =>
    parts.find((part) => part.type === type)?.value ?? "";
  // Intl can emit hour 24 for midnight even with hourCycle h23.
  const hour = get("hour") === "24" ? "00" : get("hour").padStart(2, "0");
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    time: `${hour}:${get("minute").padStart(2, "0")}`,
  };
}

/** Today's `YYYY-MM-DD` in a specific IANA timezone (server-side date resolution). */
export function todayInTz(tz: string): string {
  return zonedClock(new Date(), tz).date;
}

/** Current `HH:MM` in a specific IANA timezone. */
export function nowInTz(tz: string): string {
  return zonedClock(new Date(), tz).time;
}

/** Today's `YYYY-MM-DD` in the browser's local timezone. */
function todayLocal(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export interface DueLabel {
  label: string;
  overdue: boolean;
}

/** Human label for a due date: Today / Tomorrow / weekday / "Jul 30". */
export function formatDue(dateStr: string | null): DueLabel | null {
  if (!dateStr) return null;
  const due = parseDateOnly(dateStr);
  const today = parseDateOnly(todayLocal());
  const diffDays = Math.round(
    (due.getTime() - today.getTime()) / (1000 * 60 * 60 * 24),
  );
  const overdue = diffDays < 0;
  let label: string;
  if (diffDays === 0) label = "Today";
  else if (diffDays === 1) label = "Tomorrow";
  else if (diffDays === -1) label = "Yesterday";
  else if (diffDays > 1 && diffDays < 7)
    label = due.toLocaleDateString(undefined, { weekday: "long" });
  else label = due.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return { label, overdue };
}
