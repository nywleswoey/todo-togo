import "server-only";
import { timingSafeEqual } from "node:crypto";
import { config } from "./config";

/** Constant-time check of a bearer token. A missing secret never matches. */
export function verifyBearer(header: string | null, secret: string): boolean {
  if (!secret || !header?.startsWith("Bearer ")) return false;
  const token = header.slice("Bearer ".length);
  const presented = Buffer.from(token);
  const expected = Buffer.from(secret);
  if (presented.length !== expected.length) return false;
  return timingSafeEqual(presented, expected);
}

/** Constant-time check of a presented PIN against the configured APP_PIN. */
export function verifyPin(pin: unknown): boolean {
  if (typeof pin !== "string") return false;
  const a = Buffer.from(pin);
  const b = Buffer.from(config.appPin);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
