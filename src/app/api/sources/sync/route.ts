import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { config } from "@/lib/config";
import { runScheduledSync } from "@/lib/sources/run";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function bearerMatches(header: string | null, secret: string): boolean {
  const match = header?.match(/^Bearer (.+)$/);
  if (!match) return false;
  const given = Buffer.from(match[1]);
  const expected = Buffer.from(secret);
  if (given.length !== expected.length) return false;
  return timingSafeEqual(given, expected);
}

/**
 * POST /api/sources/sync — the 15-minute job in vercel.json. No PIN session:
 * the bearer is the gate, so a missing or wrong secret writes nothing.
 */
export async function POST(req: Request) {
  const secret = config.cronSecret;
  if (!secret || !bearerMatches(req.headers.get("authorization"), secret)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const result = await runScheduledSync();
  return NextResponse.json(result);
}
