import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { config } from "@/lib/config";
import { googleAuthorizeUrl } from "@/lib/sources/google-calendar";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const STATE_COOKIE = "gcal_oauth_state";

/** GET /api/calendar/connect — start Google sign-in. No account is pre-filled. */
export function GET(req: Request) {
  const clientId = config.googleClientId;
  if (!clientId) {
    const url = new URL("/", req.url);
    url.searchParams.set("calendar", "unconfigured");
    return NextResponse.redirect(url);
  }
  const state = randomUUID();
  const redirectUri = new URL("/api/calendar/callback", req.url).toString();
  const destination = googleAuthorizeUrl({ clientId, redirectUri, state });
  const response = NextResponse.redirect(destination);
  response.cookies.set(STATE_COOKIE, state, {
    httpOnly: true,
    sameSite: "lax",
    secure: new URL(req.url).protocol === "https:",
    maxAge: 600,
    path: "/api/calendar",
  });
  return response;
}
