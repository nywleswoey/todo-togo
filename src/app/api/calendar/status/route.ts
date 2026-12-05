import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getCalendarGrant } from "@/lib/sources/grant";
import { getLastSyncError } from "@/lib/sources/sync-state";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET /api/calendar/status — whether a Google account is connected. Never returns the token. */
export async function GET() {
  const db = getDb();
  const grant = await getCalendarGrant(db);
  return NextResponse.json({
    connected: grant !== null,
    accountEmail: grant?.accountEmail ?? null,
    lastError: await getLastSyncError(db),
  });
}
