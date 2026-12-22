import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "@autoup/core/db";
import type { AutoUpDb } from "@autoup/core/db";

export type RequestDbRunner = <T>(
  connectionString: string,
  fn: (db: AutoUpDb) => Promise<T>
) => Promise<T>;

export async function withRequestDb<T>(
  connectionString: string,
  fn: (db: AutoUpDb) => Promise<T>
): Promise<T> {
  const client = new pg.Client({ connectionString });
  // Prevent unhandled EventEmitter errors if an idle socket drops during external fetches.
  client.on("error", () => {});
  await client.connect();
  try {
    const db = drizzle(client, { schema }) as AutoUpDb;
    return await fn(db);
  } finally {
    await client.end().catch(() => {});
  }
}
