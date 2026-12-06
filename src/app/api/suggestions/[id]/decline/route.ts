import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { declineSuggestion } from "@/lib/suggestions";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** POST /api/suggestions/:id/decline — Keep leaves the todo and does not ask again. */
export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const declined = await declineSuggestion(getDb(), id);
  if (!declined) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ ok: true });
}
