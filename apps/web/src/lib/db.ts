import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "@autoup/core/db";
import type { AutoUpDb } from "@autoup/core/db";

export async function withRequestDb<T>(
  connectionString: string,
  fn: (db: AutoUpDb) => Promise<T>
): Promise<T> {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    const db = drizzle(client, { schema }) as AutoUpDb;
    return await fn(db);
  } finally {
    await client.end().catch(() => {});
  }
}
