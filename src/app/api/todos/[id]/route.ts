import { NextResponse } from "next/server";
import { getDb, getInboxDb } from "@/lib/db";
import { deleteTodo, getTodo, setStatus, updateTodo } from "@/lib/todos";
import type { TodoStatus } from "@/lib/types";
import { captureServerEvent } from "@/lib/posthog-server";
import {
  dedupeKeyFromLink,
  writeGroupedDone,
  writeGroupedUndo,
} from "@/lib/sources/inbox";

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
    const current = status === "done" || status === "open" ? await getTodo(db, id) : null;
    const dedupeKey = current?.sourceLink
      ? dedupeKeyFromLink(current.sourceLink)
      : null;
    const writingInbox =
      current?.source === "email" &&
      dedupeKey &&
      (status === "done" || (status === "open" && current.status === "done"));
    if (writingInbox && dedupeKey) {
      const inbox = getInboxDb();
      if (!inbox) {
        return NextResponse.json(
          { error: "inbox-zero is not connected" },
          { status: 503 },
        );
      }
      try {
        if (status === "done") await writeGroupedDone(inbox, dedupeKey);
        if (status === "open" && current.status === "done") {
          await writeGroupedUndo(inbox, dedupeKey);
        }
      } catch (err) {
        console.error(
          "[todos] inbox-zero status write failed:",
          err instanceof Error ? err.message : "unknown",
        );
        return NextResponse.json(
          {
            error:
              status === "done"
                ? "could not close the email"
                : "could not restore the email",
          },
          { status: 502 },
        );
      }
    }
    todo = await setStatus(db, id, status);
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
