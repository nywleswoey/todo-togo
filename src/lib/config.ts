/**
 * Central, validated access to the app's runtime configuration.
 *
 * Single-user app: values come from env vars, read once. Server-only — never
 * import this from a client component (it would leak APP_PIN / GEMINI_API_KEY).
 */

import "server-only";

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function optional(name: string, fallback: string): string {
  const value = process.env[name];
  return value && value.trim() ? value.trim() : fallback;
}

function optionalOrNull(name: string): string | null {
  const value = process.env[name];
  return value && value.trim() ? value.trim() : null;
}

export const config = {
  get databaseUrl() {
    return required("DATABASE_URL");
  },
  get geminiApiKey() {
    return required("GEMINI_API_KEY");
  },
  get appPin() {
    return required("APP_PIN");
  },
  /** Voice-capture backend — see the registry in src/lib/interpreter.ts. */
  get captureProvider() {
    return optional("CAPTURE_PROVIDER", "gemini");
  },
  /** Model for the Gemini backend — see src/lib/interpreters/gemini.ts. */
  get geminiModel() {
    return optional("GEMINI_MODEL", "gemini-flash-lite-latest");
  },
  /**
   * How hard the Gemini backend is allowed to think. Validated against the SDK
   * enum where it is used — see src/lib/interpreters/gemini.ts.
   */
  get geminiThinkingLevel() {
    return optional("GEMINI_THINKING_LEVEL", "MINIMAL");
  },
  /**
   * Timezone for spoken dates and for the 8:00 brief and 21:00 check-in.
   * Asia/Singapore is the default because those times were chosen for that zone.
   * A host value still wins when one is set.
   */
  get serverTz() {
    return optional("SERVER_TZ", "Asia/Singapore");
  },
  /** Bearer secret for the 15-minute assistant tick and the source sync. Empty disables both routes. */
  get assistantCronSecret() {
    return optional("ASSISTANT_CRON_SECRET", "");
  },
  get vapidPublicKey() {
    return optional("VAPID_PUBLIC_KEY", "");
  },
  get vapidPrivateKey() {
    return optional("VAPID_PRIVATE_KEY", "");
  },
  /** mailto: or https URL required by the Web Push protocol. */
  get vapidSubject() {
    return optional("VAPID_SUBJECT", "mailto:todo-togo@localhost");
  },
  get googleClientId() {
    return optionalOrNull("GOOGLE_CLIENT_ID");
  },
  get googleClientSecret() {
    return optionalOrNull("GOOGLE_CLIENT_SECRET");
  },
  /**
   * Bearer for POST /api/sources/sync. Empty writes nothing. The schedule in
   * vercel.json sends only a variable with exactly this name.
   */
  get cronSecret() {
    return optional("CRON_SECRET", "");
  },
  // The self-confirm delay is a client-side build-tune — see SELF_CONFIRM_MS in
  // src/lib/drafts.ts (NEXT_PUBLIC_SELF_CONFIRM_MS), not read on the server.
};
