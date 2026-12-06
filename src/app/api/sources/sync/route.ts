import { NextResponse } from "next/server";
import { runScheduledTick } from "@/lib/assistant-tick";
import { verifyBearer } from "@/lib/auth";
import { config } from "@/lib/config";
import { runScheduledSync } from "@/lib/sources/run";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * POST /api/sources/sync — the 15-minute job in vercel.json. It runs the
 * sources sync, then the assistant tick, so the brief and nudges see what the
 * sync just wrote. One schedule, because Vercel's free plan allows 5,000
 * scheduled runs a billing period: one 15-minute schedule uses about 2,900, and
 * a second would pass the cap. No PIN session: the bearer is the gate, so a
 * missing or wrong secret writes and sends nothing.
 */
export async function POST(req: Request) {
  if (!verifyBearer(req.headers.get("authorization"), config.cronSecret)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const sync = await runScheduledSync();
  const tick = await runScheduledTick();
  return NextResponse.json({ sync, tick });
}
