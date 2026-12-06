import { NextResponse } from "next/server";
import { verifyBearer } from "@/lib/auth";
import { config } from "@/lib/config";
import { runScheduledSync } from "@/lib/sources/run";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * POST /api/sources/sync — the 15-minute job in vercel.json. No PIN session:
 * the bearer is the gate, so a missing or wrong secret writes nothing.
 */
export async function POST(req: Request) {
  if (!verifyBearer(req.headers.get("authorization"), config.cronSecret)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const result = await runScheduledSync();
  return NextResponse.json(result);
}
