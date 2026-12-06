import { expect, test } from "vitest";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { config } from "./middleware";

// The PIN gate skips only these exact paths (and everything under the two
// directory prefixes). Look-alikes sharing a prefix must still be gated.
const matches = (url: string) => unstable_doesMiddlewareMatch({ config, url });

test.each([
  "/login",
  "/login.rsc",
  "/login.segments/_tree.segment.rsc",
  "/api/auth",
  "/sw.js",
  "/manifest.webmanifest",
  "/favicon.ico",
  "/_next/image",
  "/_next/static/chunks/main.js",
  "/icons/icon-192.png",
])("%s skips the PIN gate", (path) => {
  expect(matches(path)).toBe(false);
});

test.each([
  "/",
  "/todos",
  "/login-history",
  "/login-history.rsc",
  "/api/authz",
  "/api/auth/extra",
  "/sw.jsx",
  "/swxjs",
  "/manifest.webmanifest.bak",
  "/favicon.icon",
  "/iconsx/a.png",
  "/_next/staticfoo",
])("%s is gated", (path) => {
  expect(matches(path)).toBe(true);
});
