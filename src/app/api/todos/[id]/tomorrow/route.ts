import { NextResponse } from "next/server";
import { moveTodoToTomorrow } from "@/lib/assistant-actions";
import { config } from "@/lib/config";
import { todayInTz } from "@/lib/date";
import { getDb } from "@/lib/db";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** POST /api/todos/:id/tomorrow — one tap moves the todo to the next day. */
export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const todo = await moveTodoToTomorrow(getDb(), id, todayInTz(config.serverTz));
  if (!todo) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ todo });
}
