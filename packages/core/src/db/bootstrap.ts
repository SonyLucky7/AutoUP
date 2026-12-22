import path from "node:path";
import { pathToFileURL } from "node:url";
import { sql } from "drizzle-orm";
import { createLibsqlDb, type AutoUpDb } from "./client.js";
import { SCHEMA_DDL_STATEMENTS } from "./schema.js";

/**
 * Execute all idempotent Turso/SQLite schema DDL statements sequentially against the target database.
 */
export async function applySchemaDdl(db: AutoUpDb): Promise<number> {
  let count = 0;
  for (const stmt of SCHEMA_DDL_STATEMENTS) {
    await db.run(sql.raw(stmt));
    count += 1;
  }
  return count;
}

function redactDbError(message: string, secrets: Array<string | undefined>): string {
  let out = message.replace(/(libsql|https?|postgres(?:ql)?):\/\/[^\s"'<>]+/gi, "[REDACTED_URL]");
  for (const secret of secrets) {
    if (!secret) continue;
    out = out.split(secret).join("[REDACTED]");
  }
  return out;
}

/**
 * Validate `TURSO_DATABASE_URL` (or `DATABASE_URL` fallback), apply schema DDL idempotently, and close the client.
 */
export async function runBootstrapCli(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const databaseUrl = (env.TURSO_DATABASE_URL ?? env.DATABASE_URL)?.trim();
  if (!databaseUrl) {
    throw new Error("TURSO_DATABASE_URL (or DATABASE_URL) environment variable is required");
  }
  const authToken = env.TURSO_AUTH_TOKEN?.trim() || undefined;

  const db = createLibsqlDb({ url: databaseUrl, authToken });
  try {
    const statementsApplied = await applySchemaDdl(db);
    console.log(
      JSON.stringify({
        event: "db.bootstrap.complete",
        statementsApplied,
      })
    );
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    throw new Error(redactDbError(raw, [databaseUrl, authToken]));
  } finally {
    const client = (db as { $client?: { close?: () => void } }).$client;
    if (typeof client?.close === "function") {
      client.close();
    }
  }
}

const isEntrypoint =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  runBootstrapCli().catch((err) => {
    const message = err instanceof Error ? err.message : String(err);
    console.error(JSON.stringify({ event: "db.bootstrap.error", message }));
    process.exitCode = 1;
  });
}
