import "server-only";
import { sendNotification, setVapidDetails } from "web-push";
import { config } from "./config";
import { deletePushSubscription } from "./push-subscriptions";
import type { Queryable } from "./db";
import type { PushPayload, PushSubscription } from "./types";

type PushResult = "sent" | "gone" | "failed";

export interface PushSender {
  send(subscription: PushSubscription, payload: PushPayload): Promise<PushResult>;
}

export function vapidConfigured(): boolean {
  return Boolean(config.vapidPublicKey && config.vapidPrivateKey);
}

function readStatusCode(err: unknown): number {
  if (typeof err !== "object" || err === null || !("statusCode" in err)) return 0;
  const code = err.statusCode;
  return typeof code === "number" ? code : 0;
}

/** Web Push through Chrome. A 404 or 410 means the phone dropped the subscription. */
export function createWebPushSender(): PushSender {
  setVapidDetails(
    config.vapidSubject,
    config.vapidPublicKey,
    config.vapidPrivateKey,
  );
  return {
    async send(subscription, payload) {
      try {
        await sendNotification(
          {
            endpoint: subscription.endpoint,
            keys: { p256dh: subscription.p256dh, auth: subscription.auth },
          },
          JSON.stringify(payload),
        );
        return "sent";
      } catch (err) {
        const status = readStatusCode(err);
        if (status === 404 || status === 410) return "gone";
        return "failed";
      }
    },
  };
}

export async function deliver(
  db: Queryable,
  subscriptions: PushSubscription[],
  payload: PushPayload,
  send: PushSender["send"],
): Promise<{ sent: number; failed: number }> {
  let sent = 0;
  let failed = 0;
  for (const subscription of subscriptions) {
    const result = await send(subscription, payload);
    if (result === "sent") sent += 1;
    else if (result === "gone") await deletePushSubscription(db, subscription.endpoint);
    else failed += 1;
  }
  return { sent, failed };
}
