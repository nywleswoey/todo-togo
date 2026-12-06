import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { __setDb, getDb } from "./db";

afterEach(() => __setDb(null));

test("injected PGlite satisfies the Queryable seam", async () => {
  __setDb(new PGlite());
  const { rows } = await getDb().query<{ ok: number }>("SELECT 1 AS ok");
  expect(rows[0]?.ok).toBe(1);
});

test("gen_random_uuid() is available (no extension needed)", async () => {
  __setDb(new PGlite());
  const { rows } = await getDb().query<{ id: string }>(
    "SELECT gen_random_uuid() AS id",
  );
  expect(rows[0]?.id).toMatch(/^[0-9a-f-]{36}$/);
});

describe("Neon pool wiring", () => {
  const instances: { connectionString: string }[] = [];
  const query = vi.fn<(text: string, params?: unknown[]) => Promise<unknown>>();

  beforeEach(() => {
    vi.resetModules();
    instances.length = 0;
    query.mockReset();
    query.mockResolvedValue({ rows: [{ n: 1 }] });
    vi.doMock("@neondatabase/serverless", () => ({
      Pool: class {
        query = query;
        constructor(opts: { connectionString: string }) {
          instances.push(opts);
        }
      },
    }));
    vi.stubEnv("DATABASE_URL", "postgres://main.example/db");
  });

  afterEach(() => {
    vi.doUnmock("@neondatabase/serverless");
    vi.unstubAllEnvs();
  });

  test("getDb builds one Pool from DATABASE_URL and passes text, params and rows through", async () => {
    const { getDb } = await import("./db");
    expect(instances).toHaveLength(0);
    const first = await getDb().query("SELECT $1::int AS n", [1]);
    await getDb().query("SELECT 2");
    expect(instances).toEqual([{ connectionString: "postgres://main.example/db" }]);
    expect(query).toHaveBeenNthCalledWith(1, "SELECT $1::int AS n", [1]);
    expect(first.rows).toEqual([{ n: 1 }]);
  });

  test("getInboxDb is null for a blank INBOX_ZERO_DATABASE_URL and builds no Pool", async () => {
    vi.stubEnv("INBOX_ZERO_DATABASE_URL", "   ");
    const { getInboxDb } = await import("./db");
    expect(getInboxDb()).toBeNull();
    expect(instances).toHaveLength(0);
  });

  test("getInboxDb builds a Pool from INBOX_ZERO_DATABASE_URL when set", async () => {
    vi.stubEnv("INBOX_ZERO_DATABASE_URL", "postgres://inbox.example/db");
    const { getInboxDb } = await import("./db");
    expect(getInboxDb()).not.toBeNull();
    expect(instances).toEqual([{ connectionString: "postgres://inbox.example/db" }]);
  });
});
