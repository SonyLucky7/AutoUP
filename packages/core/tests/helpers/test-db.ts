import { createClient, type Client } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import type { AutoUpDb } from "../../src/db/client.js";
import * as schema from "../../src/db/schema.js";
import { SCHEMA_DDL_STATEMENTS } from "../../src/db/schema.js";

export interface TestDbContext {
  db: AutoUpDb;
  client: Client;
  close: () => Promise<void>;
}

export async function createTestDb(): Promise<TestDbContext> {
  const client = createClient({ url: ":memory:" });
  for (const statement of SCHEMA_DDL_STATEMENTS) {
    await client.execute(statement);
  }
  const db = drizzle(client, { schema });
  return {
    db,
    client,
    close: async () => {
      client.close();
    },
  };
}
