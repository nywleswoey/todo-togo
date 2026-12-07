import type { NextResponse } from "next/server";

// Narrows parsed JSON to an object so test sinks can read wire fields as unknown.
export function jsonRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`expected a JSON object, got ${JSON.stringify(value)}`);
  }
  return value as Record<string, unknown>;
}

type Body<R> = R extends NextResponse<infer T> ? T : never;

// Reads a 2xx handler response as the success body the handler passed to
// NextResponse.json; a non-2xx status fails with the body in the message.
export async function okJson<R extends Response>(res: R): Promise<Exclude<Body<R>, { error: string }>> {
  if (!res.ok) throw new Error(`expected 2xx, got ${res.status}: ${await res.text()}`);
  return (await res.json()) as Exclude<Body<R>, { error: string }>;
}
