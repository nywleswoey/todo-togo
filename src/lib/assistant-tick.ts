import "server-only";
import { applyAssistantPlan, type ModelPlan } from "./assistant-plan";
import {
  applyPatches,
  claimDelivery,
  listPickOutcomes,
  releaseDelivery,
  replacePicks,
} from "./assistant-store";
import { addSuggestion } from "./suggestions";
import { deliver, type PushSender } from "./push-send";
import { nudgeActions } from "./push-actions";
import { deletePushSubscription } from "./push-subscriptions";
import { listOpen } from "./todos";
import { zonedClock } from "./date";
import type { Queryable } from "./db";
import type { PushPayload, PushSubscription } from "./types";

const BRIEF_AT = "08:00";
const CHECKIN_AT = "21:00";

export interface TickDeps {
  db: Queryable;
  now: Date;
  tz: string;
  /** Titles in, a plan out. The nudge path does not call this. */
  plan: (todos: Awaited<ReturnType<typeof listOpen>>, today: string, tz: string) => Promise<ModelPlan | null>;
  send: PushSender["send"];
  subscriptions: () => Promise<PushSubscription[]>;
}

export interface TickResult {
  brief: boolean;
  checkin: boolean;
  nudges: number;
  modelCalls: number;
  pushes: number;
}

/**
 * One tick of the 15-minute job. The brief runs on the first tick at or after
 * 08:00 that day, including a late run, so a delayed schedule still plans the
 * day. Nudges never call the model. A claimed delivery is released when every
 * subscribed phone failed, so the next tick can try again.
 */
export async function runAssistantTick(deps: TickDeps): Promise<TickResult> {
  const { date, time } = zonedClock(deps.now, deps.tz);
  const result: TickResult = {
    brief: false,
    checkin: false,
    nudges: 0,
    modelCalls: 0,
    pushes: 0,
  };
  if (time >= BRIEF_AT) {
    const brief = await runBrief(deps, date);
    result.brief = brief.sent;
    result.modelCalls += brief.modelCalls;
    result.pushes += brief.pushes;
  }
  if (time >= CHECKIN_AT) {
    const checkin = await runCheckin(deps, date);
    result.checkin = checkin.sent;
    result.pushes += checkin.pushes;
  }
  const nudges = await runNudges(deps, date, time);
  result.nudges = nudges.sent;
  result.pushes += nudges.pushes;
  return result;
}

async function runBrief(
  deps: TickDeps,
  date: string,
): Promise<{ sent: boolean; modelCalls: number; pushes: number }> {
  const key = `brief:${date}`;
  if (!(await claimDelivery(deps.db, key, "brief"))) {
    return { sent: false, modelCalls: 0, pushes: 0 };
  }
  try {
    const open = await listOpen(deps.db);
    let model: ModelPlan | null = null;
    let modelCalls = 0;
    if (open.length > 0) {
      modelCalls = 1;
      try {
        model = await deps.plan(open, date, deps.tz);
      } catch {
        model = null;
      }
    }
    // A model failure still moves overdue items. The pass's job is the list.
    const applied = applyAssistantPlan(open, date, model);
    await applyPatches(deps.db, applied.patches);
    for (const suggestion of applied.suggestions) {
      await addSuggestion(deps.db, suggestion);
    }
    await replacePicks(deps.db, date, applied.picks);
    const payload: PushPayload = {
      kind: "brief",
      title: "Today",
      body: applied.brief,
      url: "/today",
    };
    const pushes = await pushOrRelease(deps, key, payload);
    return { sent: true, modelCalls, pushes };
  } catch (err) {
    await releaseDelivery(deps.db, key);
    throw err;
  }
}

async function runCheckin(
  deps: TickDeps,
  date: string,
): Promise<{ sent: boolean; pushes: number }> {
  const key = `checkin:${date}`;
  if (!(await claimDelivery(deps.db, key, "checkin"))) {
    return { sent: false, pushes: 0 };
  }
  try {
    const picks = await listPickOutcomes(deps.db, date);
    const slipped = picks.filter((pick) => pick.status === "open");
    const done = picks.filter((pick) => pick.status === "done").length;
    let body = "Nothing was picked for today.";
    if (picks.length > 0 && slipped.length === 0) {
      body = "All of today's picks are done.";
    } else if (slipped.length > 0) {
      const title = slipped[0]?.title ?? "One task";
      body = `${done} of ${picks.length} done. ${title} to tomorrow?`;
    }
    const payload: PushPayload = {
      kind: "checkin",
      title: "Check-in",
      body,
      url: "/today",
    };
    const pushes = await pushOrRelease(deps, key, payload);
    return { sent: true, pushes };
  } catch (err) {
    await releaseDelivery(deps.db, key);
    throw err;
  }
}

async function runNudges(
  deps: TickDeps,
  date: string,
  time: string,
): Promise<{ sent: number; pushes: number }> {
  const open = await listOpen(deps.db);
  let sent = 0;
  let pushes = 0;
  for (const todo of open) {
    if (!todo.timeOfDay || todo.timeOfDay > time) continue;
    if (todo.dueDate !== date) continue;
    if (todo.snoozedUntil && todo.snoozedUntil > date) continue;
    const key = `nudge:${todo.id}:${date}:${todo.timeOfDay}`;
    if (!(await claimDelivery(deps.db, key, "nudge"))) continue;
    const subscriptions = await deps.subscriptions();
    let failed = 0;
    let delivered = 0;
    for (const subscription of subscriptions) {
      const actions = nudgeActions(subscription.maxActions);
      const payload: PushPayload = {
        kind: "nudge",
        title: todo.title,
        body: `Due ${todo.timeOfDay}`,
        url: "/today",
        todoId: todo.id,
        ...(actions ? { actions } : {}),
      };
      const result = await deps.send(subscription, payload);
      if (result === "sent") delivered += 1;
      else if (result === "gone") {
        await deletePushSubscription(deps.db, subscription.endpoint);
      } else failed += 1;
    }
    if (subscriptions.length > 0 && delivered === 0 && failed > 0) {
      await releaseDelivery(deps.db, key);
      continue;
    }
    sent += 1;
    pushes += delivered;
  }
  return { sent, pushes };
}

async function pushOrRelease(
  deps: TickDeps,
  key: string,
  payload: PushPayload,
): Promise<number> {
  const subscriptions = await deps.subscriptions();
  if (subscriptions.length === 0) return 0;
  const { sent, failed } = await deliver(deps.db, subscriptions, payload, deps.send);
  if (sent === 0 && failed > 0) {
    await releaseDelivery(deps.db, key);
  }
  return sent;
}
