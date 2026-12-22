import path from "node:path";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { describe, expect, it } from "vitest";
import { applySchemaDdl, runBootstrapCli } from "../src/db/bootstrap.js";
import { resolveLibsqlUrl } from "../src/db/client.js";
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
  it("applies all schema DDL statements on a fresh Turso/SQLite database and is idempotent on re-run", async () => {
    const client = createClient({ url: ":memory:" });
    const db = drizzle(client, { schema });

    try {
      const firstCount = await applySchemaDdl(db);
      expect(firstCount).toBe(SCHEMA_DDL_STATEMENTS.length);

      const tablesResult = await client.execute(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`
      );
      const tableNames = tablesResult.rows.map((row) => String(row.name));

      for (const expectedTable of EXPECTED_TABLES) {
        expect(tableNames).toContain(expectedTable);
      }
      expect(tableNames).toHaveLength(EXPECTED_TABLES.length);

      const secondCount = await applySchemaDdl(db);
      expect(secondCount).toBe(SCHEMA_DDL_STATEMENTS.length);
    } finally {
      client.close();
    }
  });

  it("rejects cleanly when TURSO_DATABASE_URL / DATABASE_URL is missing", async () => {
    await expect(runBootstrapCli({})).rejects.toThrow(/TURSO_DATABASE_URL/i);
    await expect(runBootstrapCli({ TURSO_DATABASE_URL: "   " })).rejects.toThrow(/TURSO_DATABASE_URL/i);
  });

  it("normalizes relative file: URLs consistently across monorepo workspaces while leaving remote/absolute URLs intact", () => {
    expect(resolveLibsqlUrl("libsql://autoup-prod.turso.io")).toBe("libsql://autoup-prod.turso.io");
    expect(resolveLibsqlUrl(":memory:")).toBe(":memory:");
    expect(resolveLibsqlUrl("file:///tmp/autoup.db")).toBe("file:///tmp/autoup.db");

    const repoRoot = path.resolve(process.cwd(), "..", "..");
    const fromRoot = resolveLibsqlUrl("file:./autoup.db", repoRoot);
    const fromCore = resolveLibsqlUrl("file:./autoup.db", path.join(repoRoot, "packages", "core"));
    const fromWeb = resolveLibsqlUrl("file:./autoup.db", path.join(repoRoot, "apps", "web"));
    const fromWorker = resolveLibsqlUrl("file:./autoup.db", path.join(repoRoot, "apps", "worker"));

    expect(fromCore).toBe(fromRoot);
    expect(fromWeb).toBe(fromRoot);
    expect(fromWorker).toBe(fromRoot);
    expect(fromRoot.startsWith("file:///")).toBe(true);
    expect(resolveLibsqlUrl("file:./autoup.db?mode=rwc", repoRoot)).toBe(`${fromRoot}?mode=rwc`);
  });
});
