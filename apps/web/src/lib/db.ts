import { createPostgresDb, type AutoUpDb } from "@autoup/core/db";

let cachedDb: AutoUpDb | null = null;
let cachedUrl: string | null = null;

export function getDb(connectionString: string): AutoUpDb {
  if (cachedDb && cachedUrl === connectionString) {
    return cachedDb;
  }
  cachedDb = createPostgresDb(connectionString);
  cachedUrl = connectionString;
  return cachedDb;
}
