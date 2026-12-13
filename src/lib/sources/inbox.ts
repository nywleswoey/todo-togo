import type { Queryable } from "../db";
import {
  createTodo,
  findBySourceLink,
  listBySource,
  setStatus,
  updateTodo,
} from "../todos";

/**
 * Needs-attention and Done match inbox-zero's page, which lives in another
 * repository. Done wins over open, open wins over snoozed. A snoozed item
 * needs attention once snooze_until is in the past. The grouped Done write
 * sets the same columns as that page's Done route, so the next inbox-zero
 * sync can archive the email.
 */

const EMAIL_LINK_PREFIX = "inbox-zero:";

interface InboxItem {
  dedupeKey: string;
  status: "open" | "done" | "snoozed";
  snoozeUntil: string | null;
  sender: string | null;
  subject: string | null;
  why: string | null;
  link: string | null;
  updatedAt: string;
}

interface StatusPatch {
  status: "done";
  snoozeUntil: null;
  previousStatus: string;
  previousSnoozeUntil: string | null;
}

function emailLink(dedupeKey: string): string {
  return `${EMAIL_LINK_PREFIX}${dedupeKey}`;
}

/** Only an https address is kept; anything else cannot become a link. */
function httpsUrl(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

export function dedupeKeyFromLink(link: string): string | null {
  if (!link.startsWith(EMAIL_LINK_PREFIX)) return null;
  const key = link.slice(EMAIL_LINK_PREFIX.length);
  return key ? key : null;
}

function needsAttention(
  item: Pick<InboxItem, "status" | "snoozeUntil">,
  now: Date,
): boolean {
  if (item.status === "open") return true;
  if (item.status === "snoozed" && item.snoozeUntil) {
    return new Date(item.snoozeUntil).getTime() <= now.getTime();
  }
  return false;
}

function mergeItemStatus(
  members: Pick<InboxItem, "status" | "snoozeUntil">[],
): { status: InboxItem["status"]; snoozeUntil: string | null } {
  if (members.some((member) => member.status === "done")) {
    return { status: "done", snoozeUntil: null };
  }
  if (members.some((member) => member.status === "open")) {
    return { status: "open", snoozeUntil: null };
  }
  const untils = members
    .map((member) => member.snoozeUntil)
    .filter((until): until is string => Boolean(until))
    .sort();
  return { status: "snoozed", snoozeUntil: untils[0] ?? null };
}

function groupItems(rows: InboxItem[]): InboxItem[] {
  const groups = new Map<string, InboxItem[]>();
  for (const row of rows) {
    const list = groups.get(row.dedupeKey);
    if (list) list.push(row);
    else groups.set(row.dedupeKey, [row]);
  }
  const merged: InboxItem[] = [];
  for (const [key, members] of groups) {
    const rep = members.reduce((a, b) => (b.updatedAt >= a.updatedAt ? b : a));
    merged.push({
      ...rep,
      dedupeKey: key,
      // A newer Outlook copy must not hide a Gmail copy's link.
      link:
        [rep, ...members].find((member) => member.link !== null)?.link ?? null,
      ...mergeItemStatus(members),
    });
  }
  return merged;
}

/** One line: sender and the reason. Newlines cannot smuggle a body in. */
function emailDetail(item: Pick<InboxItem, "sender" | "why">): string | null {
  const parts = [item.sender, item.why]
    .map((part) => part?.replace(/\s+/g, " ").trim() ?? "")
    .filter(Boolean);
  if (parts.length === 0) return null;
  return parts.join(" — ").slice(0, 280);
}

function emailTitle(item: Pick<InboxItem, "subject" | "sender">): string {
  const subject = item.subject?.replace(/\s+/g, " ").trim();
  if (subject) return subject;
  const sender = item.sender?.replace(/\s+/g, " ").trim();
  return sender || "Email";
}

function donePatch(
  current: { status: string; snoozeUntil: string | null },
): StatusPatch {
  return {
    status: "done",
    snoozeUntil: null,
    previousStatus: current.status,
    previousSnoozeUntil: current.snoozeUntil,
  };
}

interface ItemRow {
  dedupe_key: string;
  status: InboxItem["status"];
  snooze_until: string | null;
  previous_status: string | null;
  previous_snooze_until: string | null;
  sender: string | null;
  subject: string | null;
  why: string | null;
  link: string | null;
  updated_at: string;
}

function asTime(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (value instanceof Date) return value.toISOString();
  return null;
}

function toItem(row: ItemRow): InboxItem {
  return {
    dedupeKey: row.dedupe_key,
    status: row.status,
    snoozeUntil: asTime(row.snooze_until),
    sender: row.sender,
    subject: row.subject,
    why: row.why,
    link: httpsUrl(row.link),
    updatedAt: asTime(row.updated_at) ?? "",
  };
}

const ITEM_COLS = `
  dedupe_key,
  status,
  snooze_until::text AS snooze_until,
  previous_status,
  previous_snooze_until::text AS previous_snooze_until,
  sender,
  subject,
  why,
  link,
  updated_at::text AS updated_at
`;

async function loadAttention(inbox: Queryable): Promise<InboxItem[]> {
  const { rows } = await inbox.query<ItemRow>(
    `SELECT ${ITEM_COLS} FROM items
     WHERE status IN ('open', 'snoozed')
     ORDER BY updated_at DESC
     LIMIT 2000`,
  );
  return rows.map(toItem);
}

async function loadKeys(inbox: Queryable, keys: string[]): Promise<InboxItem[]> {
  if (keys.length === 0) return [];
  const placeholders = keys.map((_, index) => `$${index + 1}`).join(", ");
  const { rows } = await inbox.query<ItemRow>(
    `SELECT ${ITEM_COLS} FROM items WHERE dedupe_key IN (${placeholders})`,
    keys,
  );
  return rows.map(toItem);
}

export interface DoneWrite {
  written: boolean;
  reason: "written" | "already-done" | "missing";
}

/**
 * The same grouped update inbox-zero's Done route applies: every row that
 * shares the dedupe key, with the merged status saved as previous_status.
 */
export async function writeGroupedDone(
  inbox: Queryable,
  dedupeKey: string,
): Promise<DoneWrite> {
  const { rows } = await inbox.query<ItemRow>(
    `SELECT ${ITEM_COLS} FROM items WHERE dedupe_key = $1`,
    [dedupeKey],
  );
  if (rows.length === 0) return { written: false, reason: "missing" };
  // Skip only when every copy is done. One done sibling must not hide an open copy.
  if (rows.every((row) => row.status === "done")) {
    return { written: false, reason: "already-done" };
  }
  const merged = mergeItemStatus(rows.map(toItem));
  const patch = donePatch(merged);
  await inbox.query(
    `UPDATE items SET status = $1, snooze_until = $2, previous_status = $3,
     previous_snooze_until = $4, updated_at = now()
     WHERE dedupe_key = $5`,
    [
      patch.status,
      patch.snoozeUntil,
      patch.previousStatus,
      patch.previousSnoozeUntil,
      dedupeKey,
    ],
  );
  return { written: true, reason: "written" };
}

export interface UndoWrite {
  written: boolean;
  reason: "written" | "not-done" | "missing";
}

function undoStatus(value: string | null): InboxItem["status"] {
  if (value === "open" || value === "done" || value === "snoozed") return value;
  return "open";
}

/**
 * The grouped undo inbox-zero's undo route applies: status and snooze come
 * from the row that still has previous_status, then those columns are cleared.
 */
export async function writeGroupedUndo(
  inbox: Queryable,
  dedupeKey: string,
): Promise<UndoWrite> {
  const { rows } = await inbox.query<ItemRow>(
    `SELECT ${ITEM_COLS} FROM items WHERE dedupe_key = $1
     ORDER BY previous_status IS NULL`,
    [dedupeKey],
  );
  if (rows.length === 0) return { written: false, reason: "missing" };
  if (!rows.every((row) => row.status === "done")) {
    return { written: false, reason: "not-done" };
  }
  const source = rows[0];
  await inbox.query(
    `UPDATE items SET status = $1, snooze_until = $2, previous_status = NULL,
     previous_snooze_until = NULL, updated_at = now()
     WHERE dedupe_key = $3`,
    [undoStatus(source.previous_status), asTime(source.previous_snooze_until), dedupeKey],
  );
  return { written: true, reason: "written" };
}

/**
 * Mark every copy of an email that has an open todo, so inbox-zero lists it
 * under In todos. Called only after the todo row exists. It never touches
 * status, so a done copy keeps its place and stays archived.
 */
async function stampGroup(inbox: Queryable, dedupeKey: string): Promise<void> {
  await inbox.query(
    `UPDATE items SET todo_at = now()
     WHERE dedupe_key = $1 AND todo_at IS NULL AND status <> 'done'`,
    [dedupeKey],
  );
}

export interface EmailSyncResult {
  created: number;
  closed: number;
  reopened: number;
}

export async function syncEmail(
  db: Queryable,
  inbox: Queryable,
  now: Date,
): Promise<EmailSyncResult> {
  const groups = groupItems(await loadAttention(inbox));
  let created = 0;
  let closed = 0;
  let reopened = 0;

  for (const group of groups) {
    if (!needsAttention(group, now)) continue;
    const link = emailLink(group.dedupeKey);
    const title = emailTitle(group);
    const detail = emailDetail(group);
    const sourceUrl = group.link;
    const existing = await findBySourceLink(db, "email", link);
    if (!existing) {
      await createTodo(db, {
        title,
        source: "email",
        sourceLink: link,
        sourceDetail: detail,
        sourceUrl,
      });
      created += 1;
      await stampGroup(inbox, group.dedupeKey);
      continue;
    }
    if (existing.status === "done") {
      await setStatus(db, existing.id, "open");
      reopened += 1;
    }
    if (
      existing.title !== title ||
      existing.sourceDetail !== detail ||
      existing.sourceUrl !== sourceUrl ||
      existing.status === "done"
    ) {
      await updateTodo(db, existing.id, { title, sourceDetail: detail, sourceUrl });
    }
    // An archived todo (dropped by a merge) stamps no copy that is not stamped yet.
    // A stamp already written stays; undoing it would be a new inbox-zero write.
    if (existing.status !== "archived") await stampGroup(inbox, group.dedupeKey);
  }

  const linked = await listBySource(db, "email");
  const keys = linked
    .map((todo) => (todo.sourceLink ? dedupeKeyFromLink(todo.sourceLink) : null))
    .filter((key): key is string => key !== null);
  const rowsByKey = new Map<string, InboxItem[]>();
  for (const row of await loadKeys(inbox, keys)) {
    const list = rowsByKey.get(row.dedupeKey);
    if (list) list.push(row);
    else rowsByKey.set(row.dedupeKey, [row]);
  }
  for (const todo of linked) {
    if (todo.status !== "open" || !todo.sourceLink) continue;
    const key = dedupeKeyFromLink(todo.sourceLink);
    if (!key) continue;
    const rows = rowsByKey.get(key);
    // Match the page: a still-open copy keeps the item in needs-attention even
    // when a sibling copy is already done. Close only once no copy needs
    // attention and one of them is done.
    if (!rows || rows.some((row) => needsAttention(row, now))) continue;
    if (!rows.some((row) => row.status === "done")) continue;
    await setStatus(db, todo.id, "done");
    closed += 1;
  }

  return { created, closed, reopened };
}
