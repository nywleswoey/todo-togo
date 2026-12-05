import type { Recurrence } from "../types";

/** Add days to a `YYYY-MM-DD` date. Date-only, so timezone offsets cannot shift the day. */
export function addDays(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  const utc = new Date(Date.UTC(year, month - 1, day + days));
  return utc.toISOString().slice(0, 10);
}

function lastDayOfMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function clampDay(year: number, month: number, day: number): string {
  const clamped = Math.min(day, lastDayOfMonth(year, month));
  const monthText = String(month).padStart(2, "0");
  const dayText = String(clamped).padStart(2, "0");
  return `${year}-${monthText}-${dayText}`;
}

function matches(rule: Recurrence, date: string): boolean {
  const [year, month, day] = date.split("-").map(Number);
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  switch (rule.freq) {
    case "daily":
      return true;
    case "weekly":
      return weekday === rule.weekday;
    case "monthly":
      return day === Math.min(rule.day, lastDayOfMonth(year, month));
    case "yearly":
      return (
        month === rule.month &&
        day === Math.min(rule.day, lastDayOfMonth(year, month))
      );
  }
}

/** First date on or after `today` that the schedule hits. */
export function firstOnOrAfter(rule: Recurrence, today: string): string {
  if (rule.freq === "monthly") {
    const [year, month] = today.split("-").map(Number);
    const thisMonth = clampDay(year, month, rule.day);
    if (thisMonth >= today) return thisMonth;
    const nextMonth = month === 12 ? 1 : month + 1;
    const nextYear = month === 12 ? year + 1 : year;
    return clampDay(nextYear, nextMonth, rule.day);
  }
  if (rule.freq === "yearly") {
    const [year] = today.split("-").map(Number);
    const thisYear = clampDay(year, rule.month, rule.day);
    if (thisYear >= today) return thisYear;
    return clampDay(year + 1, rule.month, rule.day);
  }
  let cursor = today;
  for (let i = 0; i < 370; i++) {
    if (matches(rule, cursor)) return cursor;
    cursor = addDays(cursor, 1);
  }
  return today;
}

/** First date strictly after `date` that the schedule hits. */
export function firstStrictlyAfter(rule: Recurrence, date: string): string {
  return firstOnOrAfter(rule, addDays(date, 1));
}

function zonedClock(instant: Date, timeZone: string): string {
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
    parts.find((part) => part.type === type)?.value ?? "00";
  const hour = get("hour") === "24" ? "00" : get("hour");
  return `${get("year")}-${get("month")}-${get("day")}T${hour}:${get("minute")}`;
}

/** UTC instant of midnight on `date` in `timeZone`, as an ISO string. */
export function startOfZonedDay(date: string, timeZone: string): string {
  const probe = Date.parse(`${date}T00:00:00Z`);
  const seen = Date.parse(`${zonedClock(new Date(probe), timeZone)}:00Z`);
  const target = Date.parse(`${date}T00:00:00Z`);
  return new Date(probe - (seen - target)).toISOString();
}
