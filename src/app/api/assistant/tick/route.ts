import { NextResponse } from "next/server";
import { runAssistantTick } from "@/lib/assistant-tick";
import { planWithGemini } from "@/lib/assistant-model";
import { verifyBearer } from "@/lib/auth";
import { config } from "@/lib/config";
import { getDb } from "@/lib/db";
import { listPushSubscriptions } from "@/lib/push-subscriptions";
import { createWebPushSender, vapidConfigured } from "@/lib/push-send";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** POST /api/assistant/tick — the 15-minute job. No PIN session; bearer secret only. */
export async function POST(req: Request) {
  if (!verifyBearer(req.headers.get("authorization"), config.assistantCronSecret)) {
    return NextResponse.json({ error: "Locked" }, { status: 401 });
  }
  const sender = vapidConfigured() ? createWebPushSender() : null;
  const result = await runAssistantTick({
    db: getDb(),
    now: new Date(),
    tz: config.serverTz,
    plan: planWithGemini,
    send: sender ? sender.send.bind(sender) : () => Promise.resolve("failed"),
    subscriptions: () => (sender ? listPushSubscriptions(getDb()) : Promise.resolve([])),
  });
  return NextResponse.json(result);
}
