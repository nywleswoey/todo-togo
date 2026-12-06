import { NextResponse } from "next/server";
import { config } from "@/lib/config";
import { todayInTz } from "@/lib/date";
import { getDb } from "@/lib/db";
import { listSuggestions } from "@/lib/suggestions";
import { getTodo, listDueForToday } from "@/lib/todos";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET /api/today — today's actionable todos and proposals awaiting a tap. */
export async function GET() {
  const db = getDb();
  const date = todayInTz(config.serverTz);
  const todos = await listDueForToday(db, date);
  const pending = await listSuggestions(db);
  const suggestions = [];
  for (const suggestion of pending) {
    const todo = await getTodo(db, suggestion.todoId);
    if (!todo || todo.status !== "open") continue;
    suggestions.push({ ...suggestion, title: todo.title });
  }
  return NextResponse.json({ date, todos, suggestions });
}
