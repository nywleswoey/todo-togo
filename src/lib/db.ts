/**
 * Database access seam.
 *
 * The whole app talks to Postgres through a single tiny `Queryable` interface —
 * `query(text, params) -> { rows }`. In production that's a Neon serverless pool;
 * in tests it's an in-process PGlite instance. Both expose the same shape, so
 * nothing downstream (data access, the capture route) knows or cares which it is.
 */

import "server-only";

export interface Queryable {
  query<Row = Record<string, unknown>>(
    text: string,
    params?: unknown[],
  ): Promise<{ rows: Row[] }>;
}

let override: Queryable | null = null;
let pool: Queryable | null = null;
let inboxOverride: Queryable | null = null;
let inboxPool: Queryable | null = null;

/** Inject a Queryable (used by tests to swap in PGlite). */
export function __setDb(db: Queryable | null): void {
  override = db;
}

/** Inject inbox-zero's database. Null means the env var decides. */
export function __setInboxDb(db: Queryable | null): void {
  inboxOverride = db;
}

function neonPool(connectionString: string): Queryable {
  // Lazy import so tests that inject a db never touch the Neon driver / env.
  // require (not dynamic import) keeps getDb synchronous for its many callers.
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { Pool } = require("@neondatabase/serverless") as typeof import("@neondatabase/serverless");
  /* eslint-enable @typescript-eslint/no-require-imports */
  const p = new Pool({ connectionString });
  return {
    query: (text, params) => p.query(text, params as never) as never,
  };
}

export function getDb(): Queryable {
  if (override) return override;
  if (!pool) {
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { config } = require("./config") as typeof import("./config");
    /* eslint-enable @typescript-eslint/no-require-imports */
    pool = neonPool(config.databaseUrl);
  }
  return pool;
}

/** Inbox-zero's database, or null when INBOX_ZERO_DATABASE_URL is unset. */
export function getInboxDb(): Queryable | null {
  if (inboxOverride) return inboxOverride;
  // Read the env var here, not through config: this function runs on the sync
  // path when no inbox database is injected, and requiring config from the
  // bundled test build does not resolve.
  const url = process.env.INBOX_ZERO_DATABASE_URL?.trim();
  if (!url) return null;
  if (!inboxPool) inboxPool = neonPool(url);
  return inboxPool;
}
