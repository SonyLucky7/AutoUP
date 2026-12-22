import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it } from "vitest";
import { applySchemaDdl, runBootstrapCli } from "../src/db/bootstrap.js";
import type { AutoUpDb } from "../src/db/client.js";
import * as schema from "../src/db/schema.js";
import { SCHEMA_DDL_STATEMENTS } from "../src/db/schema.js";

const EXPECTED_TABLES = [
  "users",
  "workspaces",
  "platform_connections",
  "schedule_rules",
  "media_assets",
  "publish_jobs",
  "publish_logs",
  "trend_snapshots",
] as const;

describe("db bootstrap DDL runner", () => {
  it("applies all schema DDL statements on a fresh database and is idempotent on re-run", async () => {
    const client = new PGlite();
    const db = drizzle(client, { schema }) as unknown as AutoUpDb;

    try {
      const firstCount = await applySchemaDdl(db);
      expect(firstCount).toBe(SCHEMA_DDL_STATEMENTS.length);

      const tablesResult = await client.query<{ tablename: string }>(
        `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`
      );
      const tableNames = tablesResult.rows.map((row) => row.tablename);

      for (const expectedTable of EXPECTED_TABLES) {
        expect(tableNames).toContain(expectedTable);
      }
      expect(tableNames).toHaveLength(EXPECTED_TABLES.length);

      const secondCount = await applySchemaDdl(db);
      expect(secondCount).toBe(SCHEMA_DDL_STATEMENTS.length);
    } finally {
      await client.close();
    }
  });

  it("rejects cleanly when DATABASE_URL is missing", async () => {
    await expect(runBootstrapCli({})).rejects.toThrow(/DATABASE_URL/i);
    await expect(runBootstrapCli({ DATABASE_URL: "   " })).rejects.toThrow(/DATABASE_URL/i);
  });
});
