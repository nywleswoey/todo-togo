import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { savePushSubscription } from "@/lib/push-subscriptions";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** POST /api/push/subscriptions — store the phone's Chrome subscription. */
export async function POST(req: Request) {
  const body: unknown = await req.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "invalid body" }, { status: 400 });
  }
  const record = body as Record<string, unknown>;
  const keys = record.keys;
  if (!keys || typeof keys !== "object") {
    return NextResponse.json({ error: "keys are required" }, { status: 400 });
  }
  const keyRecord = keys as Record<string, unknown>;
  try {
    const subscription = await savePushSubscription(getDb(), {
      endpoint: typeof record.endpoint === "string" ? record.endpoint : "",
      expirationTime:
        typeof record.expirationTime === "number" ? record.expirationTime : null,
      keys: {
        p256dh: typeof keyRecord.p256dh === "string" ? keyRecord.p256dh : "",
        auth: typeof keyRecord.auth === "string" ? keyRecord.auth : "",
      },
      maxActions: typeof record.maxActions === "number" ? record.maxActions : null,
    });
    return NextResponse.json({ subscription }, { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "invalid subscription";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
