import "server-only";
import type { Queryable } from "./db";
import type { PushSubscription } from "./types";

const COLS = `
  id,
  endpoint,
  p256dh,
  auth,
  expiration_ms::text AS expiration_ms,
  max_actions,
  created_at::text AS created_at
`;

interface Row {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  expiration_ms: string | null;
  max_actions: number | null;
  created_at: string;
}

function toSubscription(row: Row): PushSubscription {
  return {
    id: row.id,
    endpoint: row.endpoint,
    p256dh: row.p256dh,
    auth: row.auth,
    expirationTime:
      row.expiration_ms === null ? null : Number(row.expiration_ms),
    maxActions: row.max_actions,
    createdAt: row.created_at,
  };
}

export interface ChromePushSubscription {
  endpoint: string;
  expirationTime?: number | null;
  keys: { p256dh: string; auth: string };
  /** Notification.maxActions, omitted when the phone did not report it. */
  maxActions?: number | null;
}

function requiredText(value: unknown, name: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${name} is required`);
  }
  return value.trim();
}

/**
 * Save a Chrome push subscription. The same endpoint updates in place so a
 * phone that subscribes again does not leave a second row.
 */
export async function savePushSubscription(
  db: Queryable,
  input: ChromePushSubscription,
): Promise<PushSubscription> {
  const endpoint = requiredText(input.endpoint, "endpoint");
  const p256dh = requiredText(input.keys?.p256dh, "p256dh");
  const auth = requiredText(input.keys?.auth, "auth");
  const expiration = input.expirationTime ?? null;
  if (expiration !== null && !Number.isFinite(expiration)) {
    throw new Error("expirationTime must be a finite number or null");
  }
  const maxActions = input.maxActions ?? null;
  if (
    maxActions !== null &&
    (!Number.isInteger(maxActions) || maxActions < 0)
  ) {
    throw new Error("maxActions must be a non-negative integer or null");
  }
  const { rows } = await db.query<Row>(
    `INSERT INTO push_subscriptions (endpoint, p256dh, auth, expiration_ms, max_actions)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (endpoint) DO UPDATE SET
       p256dh = EXCLUDED.p256dh,
       auth = EXCLUDED.auth,
       expiration_ms = EXCLUDED.expiration_ms,
       max_actions = COALESCE(EXCLUDED.max_actions, push_subscriptions.max_actions)
     RETURNING ${COLS}`,
    [endpoint, p256dh, auth, expiration, maxActions],
  );
  return toSubscription(rows[0]);
}

/** Drop a subscription Chrome has expired or rejected. */
export async function deletePushSubscription(
  db: Queryable,
  endpoint: string,
): Promise<void> {
  await db.query(`DELETE FROM push_subscriptions WHERE endpoint = $1`, [
    endpoint,
  ]);
}

export async function listPushSubscriptions(
  db: Queryable,
): Promise<PushSubscription[]> {
  const { rows } = await db.query<Row>(
    `SELECT ${COLS} FROM push_subscriptions ORDER BY created_at ASC, id ASC`,
  );
  return rows.map(toSubscription);
}
