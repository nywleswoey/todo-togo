import { NextResponse } from "next/server";
import { snoozeTodo } from "@/lib/assistant-actions";
import { config } from "@/lib/config";
import { zonedParts } from "@/lib/date";
import { getDb } from "@/lib/db";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** POST /api/todos/:id/snooze — one tap, or the Snooze button on a nudge. */
export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const { date, time } = zonedParts(new Date(), config.serverTz);
  const todo = await snoozeTodo(getDb(), id, date, time);
  if (!todo) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ todo });
}
