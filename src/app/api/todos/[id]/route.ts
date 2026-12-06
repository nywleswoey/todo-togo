import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { changeTodoStatus, StatusChangeError } from "@/lib/todo-status";
import { deleteTodo, getTodo, updateTodo } from "@/lib/todos";
import type { TodoStatus } from "@/lib/types";
import { captureServerEvent } from "@/lib/posthog-server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isStatus(value: unknown): value is TodoStatus {
  return value === "open" || value === "done" || value === "archived";
}

/**
 * PATCH /api/todos/:id — edit title/date and/or move status.
 * Body: { title?, dueDate?, status? }.
 */
export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const raw: unknown = await req.json().catch(() => null);
  if (!isRecord(raw)) {
    return NextResponse.json({ error: "invalid body" }, { status: 400 });
  }
  const title = raw.title;
  const dueDate = raw.dueDate;
  const status = raw.status;
  const db = getDb();

  if (title !== undefined || dueDate !== undefined) {
    const patch: { title?: string; dueDate?: string | null } = {};
    if (typeof title === "string") patch.title = title.trim();
    if (dueDate === null || typeof dueDate === "string") {
      patch.dueDate = dueDate || null;
    }
    const updated = await updateTodo(db, id, patch);
    if (!updated) {
      return NextResponse.json({ error: "not found" }, { status: 404 });
    }
  }

  let todo = null;
  if (status !== undefined) {
    if (!isStatus(status)) {
      return NextResponse.json({ error: "invalid status" }, { status: 400 });
    }
    try {
      todo = await changeTodoStatus(db, id, status);
    } catch (err) {
      if (err instanceof StatusChangeError) {
        return NextResponse.json({ error: err.message }, { status: err.httpStatus });
      }
      throw err;
    }
    if (todo) {
      captureServerEvent("todo_status_changed", {
        status,
        has_due_date: !!todo.dueDate,
      });
    }
  } else {
    todo = await getTodo(db, id);
  }

  if (!todo) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ todo });
}

/** DELETE /api/todos/:id — remove a todo. */
export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const ok = await deleteTodo(getDb(), id);
  if (!ok) return NextResponse.json({ error: "not found" }, { status: 404 });

  captureServerEvent("todo_deleted");

  return NextResponse.json({ ok: true });
}
