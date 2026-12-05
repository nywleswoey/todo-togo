/**
 * The audio→intent contract Gemini returns in a single call, plus a defensive
 * parser that normalizes whatever the model hands back into a known shape.
 * Client-safe (no server-only) — the UI renders from these types too.
 */

export type Intent = "capture" | "command" | "unknown";
type Confidence = "high" | "low";

type RecurrenceFreq = "daily" | "weekly" | "monthly" | "yearly";

export interface SpokenRecurrence {
  freq: RecurrenceFreq;
  /** Day of month, 1-31. Used by monthly and yearly. */
  day: number | null;
  /** 0=Sunday .. 6=Saturday. Used by weekly. */
  weekday: number | null;
  /** 1-12. Used by yearly. */
  month: number | null;
}

interface Capture {
  title: string;
  /** Date-only, absolute `YYYY-MM-DD`, or null. Resolved by the model. */
  due_date: string | null;
  /** Set when the utterance is a chore that comes back on a schedule. */
  recurrence?: SpokenRecurrence | null;
}

export interface Candidate {
  id: string;
  title: string;
  confidence: Confidence;
}

interface Command {
  action: "complete";
  target_phrase: string;
  /** Ranked best-first, capped at 3, [] when nothing matched. */
  candidates: Candidate[];
}

export interface IntentResult {
  intent: Intent;
  /** Raw utterance, always present (even on unknown). */
  transcript: string;
  captures: Capture[];
  command: Command | null;
}

const MAX_CANDIDATES = 3;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function asString(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function normDueDate(v: unknown): string | null {
  return typeof v === "string" && DATE_RE.test(v) ? v : null;
}

function inRange(value: unknown, min: number, max: number): number | null {
  if (typeof value !== "number" || !Number.isInteger(value)) return null;
  if (value < min || value > max) return null;
  return value;
}

function normRecurrence(raw: unknown): SpokenRecurrence | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Record<string, unknown>;
  const freq = item.recurrence_freq ?? item.freq;
  if (
    freq !== "daily" &&
    freq !== "weekly" &&
    freq !== "monthly" &&
    freq !== "yearly"
  ) {
    return null;
  }
  const day = inRange(item.recurrence_day ?? item.day, 1, 31);
  const weekday = inRange(item.recurrence_weekday ?? item.weekday, 0, 6);
  const month = inRange(item.recurrence_month ?? item.month, 1, 12);
  if (freq === "weekly" && weekday === null) return null;
  if (freq === "monthly" && day === null) return null;
  if (freq === "yearly" && (month === null || day === null)) return null;
  return { freq, day, weekday, month };
}

function normCaptures(v: unknown): Capture[] {
  if (!Array.isArray(v)) return [];
  const out: Capture[] = [];
  for (const item of v) {
    const title = asString((item as Capture)?.title).trim();
    if (!title) continue;
    out.push({
      title,
      due_date: normDueDate((item as Capture)?.due_date),
      recurrence: normRecurrence(item),
    });
  }
  return out;
}

function normCandidates(v: unknown): Candidate[] {
  if (!Array.isArray(v)) return [];
  const out: Candidate[] = [];
  for (const item of v) {
    const id = asString((item as Candidate)?.id).trim();
    const title = asString((item as Candidate)?.title).trim();
    if (!id) continue;
    const confidence: Confidence =
      (item as Candidate)?.confidence === "high" ? "high" : "low";
    out.push({ id, title, confidence });
    if (out.length >= MAX_CANDIDATES) break;
  }
  return out;
}

/**
 * Coerce raw model output (parsed JSON or a JSON string) into an IntentResult.
 * Anything malformed degrades to `unknown` while preserving the transcript.
 */
export function parseIntent(raw: unknown): IntentResult {
  let obj = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      return { intent: "unknown", transcript: "", captures: [], command: null };
    }
  }
  const o = (obj ?? {}) as Record<string, unknown>;
  const transcript = asString(o.transcript);
  const intentRaw = o.intent;
  const intent: Intent =
    intentRaw === "capture" || intentRaw === "command" ? intentRaw : "unknown";

  if (intent === "capture") {
    const captures = normCaptures(o.captures);
    // No usable captures → treat as unknown so nothing empty is written.
    if (captures.length === 0) {
      return { intent: "unknown", transcript, captures: [], command: null };
    }
    return { intent: "capture", transcript, captures, command: null };
  }

  if (intent === "command") {
    const cmd = (o.command ?? {}) as Record<string, unknown>;
    return {
      intent: "command",
      transcript,
      captures: [],
      command: {
        action: "complete",
        target_phrase: asString(cmd.target_phrase),
        candidates: normCandidates(cmd.candidates),
      },
    };
  }

  return { intent: "unknown", transcript, captures: [], command: null };
}
