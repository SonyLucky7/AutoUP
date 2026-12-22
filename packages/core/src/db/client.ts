import { drizzle } from "drizzle-orm/node-postgres";
import type { PgDatabase } from "drizzle-orm/pg-core";
import pg from "pg";
import * as schema from "./schema.js";

export type AutoUpDb = PgDatabase<any, typeof schema>;

export function createPostgresDb(connectionString: string): AutoUpDb {
  const pool = new pg.Pool({ connectionString });
  return drizzle(pool, { schema });
}
