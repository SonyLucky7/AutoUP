import path from "node:path";
import { pathToFileURL } from "node:url";
import { sql } from "drizzle-orm";
import { createPostgresDb, type AutoUpDb } from "./client.js";
import { SCHEMA_DDL_STATEMENTS } from "./schema.js";

/**
 * Execute all idempotent schema DDL statements sequentially against the target database.
 */
export async function applySchemaDdl(db: AutoUpDb): Promise<number> {
  let count = 0;
  for (const stmt of SCHEMA_DDL_STATEMENTS) {
    await db.execute(sql.raw(stmt));
    count += 1;
  }
  return count;
}

/**
 * Validate `DATABASE_URL`, apply schema DDL idempotently, and close the Postgres pool.
 */
export async function runBootstrapCli(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const databaseUrl = env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error("DATABASE_URL environment variable is required");
  }

  const db = createPostgresDb(databaseUrl);
  try {
    const statementsApplied = await applySchemaDdl(db);
    console.log(
      JSON.stringify({
        event: "db.bootstrap.complete",
        statementsApplied,
      })
    );
  } finally {
    const client = (db as { $client?: { end?: () => Promise<void> } }).$client;
    if (typeof client?.end === "function") {
      await client.end().catch(() => undefined);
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
