/**
 * Client-side API wrapper for the todo endpoints. Client-safe (no server-only).
 */
import type { Todo } from "./types";
import type { CaptureResponse } from "./capture-result";
import { isRecord } from "./is-record";
import {
  parseCaptureResponse,
  parseTodoEnvelope,
  parseTodoList,
} from "./parse-api";

function errorText(body: unknown, field: "error" | "message"): string | undefined {
  const value = isRecord(body) ? body[field] : undefined;
  return typeof value === "string" ? value : undefined;
}

async function json(res: Response): Promise<unknown> {
  if (!res.ok) {
    const body: unknown = await res.json().catch(() => null);
    throw new Error(errorText(body, "error") ?? `Request failed (${res.status})`);
  }
  return res.json();
}

export async function fetchTodos(): Promise<Todo[]> {
  const body = await json(await fetch("/api/todos"));
  return parseTodoList(isRecord(body) ? body.todos : undefined);
}

export async function createTodoApi(input: {
  title: string;
  dueDate?: string | null;
  id?: string;
}): Promise<Todo> {
  return parseTodoEnvelope(
    await json(
      await fetch("/api/todos", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
      }),
    ),
  );
}

export async function patchTodoApi(
  id: string,
  patch: { title?: string; dueDate?: string | null; status?: Todo["status"] },
): Promise<Todo> {
  return parseTodoEnvelope(
    await json(
      await fetch(`/api/todos/${id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(patch),
      }),
    ),
  );
}

export async function deleteTodoApi(id: string): Promise<void> {
  await json(await fetch(`/api/todos/${id}`, { method: "DELETE" }));
}

/** Upload a recorded clip to the capture endpoint and get the applied result. */
export async function uploadCapture(blob: Blob): Promise<CaptureResponse> {
  const fd = new FormData();
  fd.append("audio", blob, "clip");
  const res = await fetch("/api/capture", { method: "POST", body: fd });
  if (!res.ok) {
    // Transcription/interpretation failure — caller shows a Retry toast. Surface
    // the server's `message` (the real Gemini error) so the exception captured
    // in PostHog is diagnostic rather than a bare "capture_failed".
    const body: unknown = await res.json().catch(() => null);
    throw new Error(
      `capture_failed (${res.status}): ${errorText(body, "message") ?? errorText(body, "error") ?? "unknown"}`,
    );
  }
  return parseCaptureResponse(await res.json());
}
