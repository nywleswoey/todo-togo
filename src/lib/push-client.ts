/**
 * Subscribe this browser to assistant pushes. The public key is fetched after
 * the tap; the private key stays on the server.
 */

/** Chrome reports this. The DOM types omit it, so a missing value stays null. */
function reportedMaxActions(): number | null {
  const notification = Notification as unknown as { maxActions?: unknown };
  return typeof notification.maxActions === "number" ? notification.maxActions : null;
}

function urlBase64ToUint8Array(value: string): Uint8Array {
  const padded = value + "=".repeat((4 - (value.length % 4)) % 4);
  const base64 = padded.replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

export type RemindersResult = "on" | "denied" | "unsupported" | "unconfigured";

export async function turnOnReminders(): Promise<RemindersResult> {
  if (
    !("serviceWorker" in navigator) ||
    !("PushManager" in window) ||
    !("Notification" in window)
  ) {
    return "unsupported";
  }
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return "denied";
  const keyRes = await fetch("/api/push/key");
  if (keyRes.status === 503) return "unconfigured";
  if (!keyRes.ok) return "unconfigured";
  const body = (await keyRes.json()) as { publicKey?: string };
  if (!body.publicKey) return "unconfigured";
  const registration = await navigator.serviceWorker.register("/sw.js");
  const existing = await registration.pushManager.getSubscription();
  const subscription =
    existing ??
    (await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(body.publicKey) as BufferSource,
    }));
  const json = subscription.toJSON();
  const saved = await fetch("/api/push/subscriptions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      ...json,
      maxActions: reportedMaxActions(),
    }),
  });
  if (!saved.ok) return "unconfigured";
  return "on";
}

export async function remindersOn(): Promise<boolean> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return false;
  const registration = await navigator.serviceWorker.getRegistration();
  if (!registration) return false;
  const subscription = await registration.pushManager.getSubscription();
  return subscription !== null;
}
