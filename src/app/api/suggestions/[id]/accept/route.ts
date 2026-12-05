import { NextResponse } from "next/server";
import { acceptSuggestion } from "@/lib/assistant-actions";
import { getDb } from "@/lib/db";
import { getSuggestion } from "@/lib/suggestions";
import { getTodo } from "@/lib/todos";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** POST /api/suggestions/:id/accept — one tap applies a complete or delete proposal. */
export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const db = getDb();
  const suggestion = await getSuggestion(db, id);
  if (!suggestion) return NextResponse.json({ error: "not found" }, { status: 404 });
  await acceptSuggestion(db, id);
  const todo = await getTodo(db, suggestion.todoId);
  return NextResponse.json({ ok: true, todo });
}
