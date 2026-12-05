import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE, isValidSession } from "@/lib/session";
import { captureEdgeException } from "@/lib/posthog-edge";

/**
 * Gate every app route behind the PIN session. The matcher already excludes the
 * login page, the auth endpoint, and static assets. The sync job, the assistant
 * tick (which checks its own bearer) and the /ingest analytics proxy are
 * exempted below. Everything else needs a valid session cookie: API paths get a
 * 401; page paths redirect to /login.
 *
 * Middleware runs on Edge, out of `onRequestError`'s reach (that hook only
 * reports from Node — see `src/instrumentation.ts`), so this reports its own
 * escaping errors via the Edge-safe path before rethrowing.
 */
export async function middleware(req: NextRequest) {
  try {
    return await gate(req);
  } catch (err) {
    await captureEdgeException(err, {
      path: req.nextUrl.pathname,
      method: req.method,
    });
    throw err;
  }
}

async function gate(req: NextRequest): Promise<NextResponse> {
  const { pathname } = req.nextUrl;
  // The 15-minute sync has no PIN session. The route checks its own bearer
  // and writes nothing when that bearer is missing or wrong.
  if (pathname === "/api/sources/sync") return NextResponse.next();

  // The PostHog reverse proxy is not part of the app: it must stay reachable
  // before a session exists (login-page events), and the session cookie must
  // never travel to the third-party host the /ingest rewrites point at.
  if (pathname === "/ingest" || pathname.startsWith("/ingest/")) {
    const headers = new Headers(req.headers);
    headers.delete("cookie");
    return NextResponse.next({ request: { headers } });
  }

  // The 15-minute job has no PIN session. The route checks its own bearer secret.
  if (pathname === "/api/assistant/tick") {
    return NextResponse.next();
  }

  const token = req.cookies.get(SESSION_COOKIE)?.value;
  const ok = await isValidSession(token, process.env.APP_PIN);
  if (ok) return NextResponse.next();

  if (pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "Locked" }, { status: 401 });
  }
  const url = req.nextUrl.clone();
  url.pathname = "/login";
  url.search = "";
  return NextResponse.redirect(url);
}

export const config = {
  matcher: [
    // Everything except the login page, the auth endpoint, and static assets.
    "/((?!login|api/auth|sw.js|_next/static|_next/image|favicon.ico|icons/|manifest.webmanifest).*)",
  ],
};
