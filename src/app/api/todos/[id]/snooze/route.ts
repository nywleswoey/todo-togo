import { NextResponse } from "next/server";
import { snoozeTodo } from "@/lib/assistant-actions";
import { config } from "@/lib/config";
import { todayInTz } from "@/lib/date";
import { getDb } from "@/lib/db";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** POST /api/todos/:id/snooze — one tap, or the Snooze button on a nudge. */
export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const todo = await snoozeTodo(getDb(), id, todayInTz(config.serverTz));
  if (!todo) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ todo });
}
