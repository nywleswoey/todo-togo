import { NextResponse } from "next/server";
import { config } from "@/lib/config";
import { getDb } from "@/lib/db";
import { saveCalendarGrant } from "@/lib/sources/grant";
import {
  exchangeAuthCode,
  primaryCalendarEmail,
} from "@/lib/sources/google-calendar";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const STATE_COOKIE = "gcal_oauth_state";

function fail(req: Request): NextResponse {
  const url = new URL("/", req.url);
  url.searchParams.set("calendar", "error");
  const response = NextResponse.redirect(url);
  response.cookies.set(STATE_COOKIE, "", { path: "/api/calendar", maxAge: 0 });
  return response;
}

/** GET /api/calendar/callback — store the refresh token for the account that signed in. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const cookie = req.headers
    .get("cookie")
    ?.split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${STATE_COOKIE}=`))
    ?.slice(STATE_COOKIE.length + 1);
  const clientId = config.googleClientId;
  const clientSecret = config.googleClientSecret;
  if (!code || !state || !cookie || cookie !== state || !clientId || !clientSecret) {
    return fail(req);
  }
  try {
    const redirectUri = new URL("/api/calendar/callback", req.url).toString();
    const tokens = await exchangeAuthCode(fetch, {
      clientId,
      clientSecret,
      code,
      redirectUri,
    });
    const accountEmail = await primaryCalendarEmail(fetch, tokens.accessToken);
    await saveCalendarGrant(getDb(), {
      refreshToken: tokens.refreshToken,
      accountEmail,
    });
  } catch (err) {
    console.error(
      "[calendar] sign-in failed:",
      err instanceof Error ? err.message : "unknown",
    );
    return fail(req);
  }
  const done = new URL("/", req.url);
  done.searchParams.set("calendar", "connected");
  const response = NextResponse.redirect(done);
  response.cookies.set(STATE_COOKIE, "", { path: "/api/calendar", maxAge: 0 });
  return response;
}
