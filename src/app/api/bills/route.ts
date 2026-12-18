import { NextResponse } from "next/server";
import { verifyBearer } from "@/lib/auth";
import { config } from "@/lib/config";
import { getDb } from "@/lib/db";
import { isRecord } from "@/lib/is-record";
import { upsertBillTodo } from "@/lib/todos";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function isCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/**
 * POST /api/bills — finance-manager's daily job files a card bill todo. Body:
 * { key, title, dueDate }. No PIN session: the bearer is the gate, so a
 * missing or wrong key writes nothing.
 */
export async function POST(req: Request) {
  if (!verifyBearer(req.headers.get("authorization"), config.cardBillsKey)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const raw: unknown = await req.json().catch(() => null);
  const body = isRecord(raw) ? raw : {};
  const key = typeof body.key === "string" ? body.key.trim() : "";
  const title = typeof body.title === "string" ? body.title.trim() : "";
  const dueDate = typeof body.dueDate === "string" ? body.dueDate : "";
  if (!key || !title || !isCalendarDate(dueDate)) {
    return NextResponse.json(
      { error: "key, title and a YYYY-MM-DD dueDate are required" },
      { status: 400 },
    );
  }
  const result = await upsertBillTodo(getDb(), { key, title, dueDate });
  return NextResponse.json({ result }, { status: result === "created" ? 201 : 200 });
}
