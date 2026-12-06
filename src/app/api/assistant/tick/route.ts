import { NextResponse } from "next/server";
import { runScheduledTick } from "@/lib/assistant-tick";
import { verifyBearer } from "@/lib/auth";
import { config } from "@/lib/config";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * POST /api/assistant/tick — the tick on its own. The 15-minute job runs it
 * after the sources sync instead (see /api/sources/sync). No PIN session; the
 * job's bearer secret only.
 */
export async function POST(req: Request) {
  if (!verifyBearer(req.headers.get("authorization"), config.cronSecret)) {
    return NextResponse.json({ error: "Locked" }, { status: 401 });
  }
  return NextResponse.json(await runScheduledTick());
}
