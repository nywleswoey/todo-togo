import { addDays } from "./date";
import type { Todo, TodoPriority } from "./types";

/** The morning brief names at most this many picks. */
const TODAY_CAP = 3;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const PRIORITIES = new Set<TodoPriority>(["high", "normal", "low"]);

export interface ModelPlan {
  ranks: { id: string; priority: TodoPriority }[];
  picks: string[];
  moves: { id: string; dueDate: string; timeOfDay?: string }[];
  merges: { keepId: string; dropId: string }[];
  suggestComplete: string[];
  suggestDelete: string[];
}

export interface PlanPatch {
  id: string;
  priority?: TodoPriority;
  dueDate?: string;
  timeOfDay?: string | null;
  snoozedUntil?: string | null;
  status?: "archived";
}

export interface AppliedPlan {
  patches: PlanPatch[];
  suggestions: { todoId: string; kind: "complete" | "delete" }[];
  picks: string[];
  brief: string;
}

interface Working {
  todo: Todo;
  priority: TodoPriority;
  dueDate: string | null;
  timeOfDay: string | null;
  snoozedUntil: string | null;
  archived: boolean;
}

/** Parse a model reply once. A reply that is not the plan shape is null, not a throw. */
export function parseAssistantPlan(raw: unknown): ModelPlan | null {
  if (typeof raw === "string") {
    try {
      return parseAssistantPlan(JSON.parse(raw) as unknown);
    } catch {
      return null;
    }
  }
  if (typeof raw !== "object" || raw === null) return null;
  const obj = raw as Record<string, unknown>;
  return {
    ranks: readRanks(obj.ranks),
    picks: readIds(obj.picks),
    moves: readMoves(obj.moves),
    merges: readMerges(obj.merges),
    suggestComplete: readIds(obj.suggestComplete),
    suggestDelete: readIds(obj.suggestDelete),
  };
}

/**
 * Rank, move and merge are applied. Complete and delete become proposals.
 * A duplicate is archived, not deleted, so a merge is not a delete.
 * Dates change only for overdue todos: today when picked, otherwise tomorrow
 * or a model date that is not in the past. A missing model still does that
 * and merges identical titles.
 */
export function applyAssistantPlan(
  todos: Todo[],
  today: string,
  model: ModelPlan | null,
): AppliedPlan {
  const open = todos.filter((todo) => todo.status === "open");
  const byId = new Map<string, Working>();
  for (const todo of open) {
    byId.set(todo.id, {
      todo,
      priority: todo.priority,
      dueDate: todo.dueDate,
      timeOfDay: todo.timeOfDay,
      snoozedUntil: todo.snoozedUntil,
      archived: false,
    });
  }

  const plan = model ?? emptyModel();
  const merges = [...identicalMerges(open), ...plan.merges];
  for (const merge of merges) {
    const keep = byId.get(merge.keepId);
    const drop = byId.get(merge.dropId);
    if (!keep || !drop || keep.archived || drop.archived) continue;
    // A linked row is the one a later sync must still find, so that row stays.
    const dropHoldsOnlyLink = Boolean(drop.todo.sourceLink) && !keep.todo.sourceLink;
    const archived = dropHoldsOnlyLink ? keep : drop;
    const kept = dropHoldsOnlyLink ? drop : keep;
    archived.archived = true;
    if (!kept.dueDate && archived.dueDate) kept.dueDate = archived.dueDate;
    if (!kept.timeOfDay && archived.timeOfDay) kept.timeOfDay = archived.timeOfDay;
    if (kept.priority === "normal" && archived.priority !== "normal") {
      kept.priority = archived.priority;
    }
  }

  const ranks = plan.ranks.length > 0 ? plan.ranks : fallbackRanks(open, today);
  for (const rank of ranks) {
    const row = byId.get(rank.id);
    if (!row || row.archived) continue;
    row.priority = rank.priority;
  }

  for (const move of plan.moves) {
    const row = byId.get(move.id);
    if (!row || row.archived || !isOverdue(row, today) || move.dueDate < today) continue;
    row.dueDate = move.dueDate;
    if (move.timeOfDay) row.timeOfDay = move.timeOfDay;
  }

  const picks: string[] = [];
  const requested = plan.picks.length > 0 ? plan.picks : fallbackPickIds(open);
  for (const id of requested) {
    if (picks.length >= TODAY_CAP) break;
    const row = byId.get(id);
    if (!row || row.archived || picks.includes(id)) continue;
    picks.push(id);
  }

  const tomorrow = addDays(today, 1);
  const overdue = [...byId.values()]
    .filter((row) => isOverdue(row, today))
    .sort(
      (a, b) =>
        (a.dueDate ?? "").localeCompare(b.dueDate ?? "") ||
        a.todo.id.localeCompare(b.todo.id),
    );
  for (const row of overdue) {
    if (picks.includes(row.todo.id) || picks.length < TODAY_CAP) {
      if (!picks.includes(row.todo.id)) picks.push(row.todo.id);
      row.dueDate = today;
      row.snoozedUntil = null;
    } else {
      row.dueDate = tomorrow;
    }
  }

  const suggestions: AppliedPlan["suggestions"] = [];
  for (const id of plan.suggestComplete) {
    const row = byId.get(id);
    if (!row || row.archived) continue;
    suggestions.push({ todoId: id, kind: "complete" });
  }
  for (const id of plan.suggestDelete) {
    const row = byId.get(id);
    if (!row || row.archived) continue;
    suggestions.push({ todoId: id, kind: "delete" });
  }

  return {
    patches: patchesFrom(byId),
    suggestions,
    picks,
    brief: briefLine(picks, byId),
  };
}

function isOverdue(row: Working, today: string): boolean {
  return !row.archived && row.dueDate !== null && row.dueDate < today;
}

function patchesFrom(byId: Map<string, Working>): PlanPatch[] {
  const patches: PlanPatch[] = [];
  for (const row of byId.values()) {
    if (row.archived) {
      patches.push({ id: row.todo.id, status: "archived" });
      continue;
    }
    const patch: PlanPatch = { id: row.todo.id };
    let changed = false;
    if (row.priority !== row.todo.priority) {
      patch.priority = row.priority;
      changed = true;
    }
    if (row.dueDate !== row.todo.dueDate && row.dueDate !== null) {
      patch.dueDate = row.dueDate;
      changed = true;
    }
    if (row.timeOfDay !== row.todo.timeOfDay) {
      patch.timeOfDay = row.timeOfDay;
      changed = true;
    }
    if (row.snoozedUntil !== row.todo.snoozedUntil) {
      patch.snoozedUntil = row.snoozedUntil;
      changed = true;
    }
    if (changed) patches.push(patch);
  }
  return patches;
}

function briefLine(picks: string[], byId: Map<string, Working>): string {
  const titles = picks
    .map((id) => byId.get(id)?.todo.title ?? "")
    .filter((title) => title.length > 0);
  if (titles.length === 0) return "Nothing picked for today.";
  return titles.join(", ").slice(0, 120);
}

function emptyModel(): ModelPlan {
  return {
    ranks: [],
    picks: [],
    moves: [],
    merges: [],
    suggestComplete: [],
    suggestDelete: [],
  };
}

function identicalMerges(open: Todo[]): ModelPlan["merges"] {
  const groups = new Map<string, Todo[]>();
  for (const todo of open) {
    const key = todo.title.trim().toLowerCase();
    const list = groups.get(key) ?? [];
    list.push(todo);
    groups.set(key, list);
  }
  const merges: ModelPlan["merges"] = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const keep = [...group].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))[0];
    for (const other of group) {
      if (other.id !== keep.id) merges.push({ keepId: keep.id, dropId: other.id });
    }
  }
  return merges;
}

function fallbackPickIds(open: Todo[]): string[] {
  return [...open]
    .sort((a, b) => (a.dueDate ?? "9999-99-99").localeCompare(b.dueDate ?? "9999-99-99") || a.id.localeCompare(b.id))
    .slice(0, TODAY_CAP)
    .map((todo) => todo.id);
}

function fallbackRanks(open: Todo[], today: string): ModelPlan["ranks"] {
  const week = addDays(today, 7);
  return open.map((todo) => {
    const due = todo.dueDate;
    const priority: TodoPriority =
      due === null ? "low" : due <= today ? "high" : due <= week ? "normal" : "low";
    return { id: todo.id, priority };
  });
}

function readIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((id): id is string => typeof id === "string" && id.length > 0);
}

function readRanks(value: unknown): ModelPlan["ranks"] {
  if (!Array.isArray(value)) return [];
  const ranks: ModelPlan["ranks"] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) continue;
    const row = item as Record<string, unknown>;
    if (typeof row.id !== "string" || !PRIORITIES.has(row.priority as TodoPriority)) continue;
    ranks.push({ id: row.id, priority: row.priority as TodoPriority });
  }
  return ranks;
}

function readMoves(value: unknown): ModelPlan["moves"] {
  if (!Array.isArray(value)) return [];
  const moves: ModelPlan["moves"] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) continue;
    const row = item as Record<string, unknown>;
    if (typeof row.id !== "string" || typeof row.dueDate !== "string" || !DATE.test(row.dueDate)) {
      continue;
    }
    const time =
      typeof row.timeOfDay === "string" && TIME.test(row.timeOfDay) ? row.timeOfDay : undefined;
    moves.push({
      id: row.id,
      dueDate: row.dueDate,
      ...(time ? { timeOfDay: time } : {}),
    });
  }
  return moves;
}

function readMerges(value: unknown): ModelPlan["merges"] {
  if (!Array.isArray(value)) return [];
  const merges: ModelPlan["merges"] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) continue;
    const row = item as Record<string, unknown>;
    if (typeof row.keepId !== "string" || typeof row.dropId !== "string") continue;
    if (row.keepId === row.dropId) continue;
    merges.push({ keepId: row.keepId, dropId: row.dropId });
  }
  return merges;
}
