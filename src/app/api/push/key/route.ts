import { NextResponse } from "next/server";
import { config } from "@/lib/config";
import { vapidConfigured } from "@/lib/push-send";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET /api/push/key — the public VAPID key. The private key never leaves the server. */
export function GET() {
  if (!vapidConfigured()) {
    return NextResponse.json({ error: "push is not configured" }, { status: 503 });
  }
  return NextResponse.json({ publicKey: config.vapidPublicKey });
}
