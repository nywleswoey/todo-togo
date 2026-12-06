/**
 * Database access seam.
 *
 * The whole app talks to Postgres through a single tiny `Queryable` interface —
 * `query(text, params) -> { rows }`. In production that's a Neon serverless pool;
 * in tests it's an in-process PGlite instance. Both expose the same shape, so
 * nothing downstream (data access, the capture route) knows or cares which it is.
 */

import "server-only";
import { Pool } from "@neondatabase/serverless";
import { config } from "./config";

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
  const p = new Pool({ connectionString });
  return {
    query: async <Row,>(text: string, params?: unknown[]) => {
      const { rows } = await p.query<Record<string, unknown>>(text, params);
      return { rows: rows as Row[] };
    },
  };
}

// The Pool is built on first use because config.databaseUrl throws when
// DATABASE_URL is unset, as in tests that inject a db or a build without it.
export function getDb(): Queryable {
  if (override) return override;
  if (!pool) {
    pool = neonPool(config.databaseUrl);
  }
  return pool;
}

/** Inbox-zero's database, or null when INBOX_ZERO_DATABASE_URL is unset. */
export function getInboxDb(): Queryable | null {
  if (inboxOverride) return inboxOverride;
  const url = config.inboxZeroDatabaseUrl;
  if (!url) return null;
  if (!inboxPool) inboxPool = neonPool(url);
  return inboxPool;
}
