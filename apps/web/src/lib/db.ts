import { drizzle } from "drizzle-orm/libsql";
import * as schema from "@autoup/core/db";
import {
  createLibsqlClient,
  isLocalLibsqlUrl,
  type AutoUpDb,
  type LibsqlConnectionOptions,
} from "@autoup/core/db";

export type RequestDbRunner = <T>(
  options: LibsqlConnectionOptions,
  fn: (db: AutoUpDb) => Promise<T>
) => Promise<T>;

export async function withRequestDb<T>(
  options: LibsqlConnectionOptions,
  fn: (db: AutoUpDb) => Promise<T>
): Promise<T> {
  const client = createLibsqlClient(options);
  try {
    if (isLocalLibsqlUrl(options.url)) {
      await client.execute("PRAGMA foreign_keys = ON");
    }
    const db = drizzle(client, { schema });
    return await fn(db);
  } finally {
    try {
      await Promise.resolve(client.close());
    } catch {
      // Ignore shutdown close errors.
    }
  }
}
