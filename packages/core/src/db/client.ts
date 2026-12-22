import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient, type Client } from "@libsql/client";
import { drizzle, type LibSQLDatabase } from "drizzle-orm/libsql";
import * as schema from "./schema.js";

export type AutoUpDb = LibSQLDatabase<typeof schema>;

export interface LibsqlConnectionOptions {
  url: string;
  authToken?: string;
}

export function isLocalLibsqlUrl(url: string): boolean {
  const trimmed = url.trim().toLowerCase();
  return trimmed === ":memory:" || trimmed.startsWith("file:");
}

const WORKSPACE_SUFFIX_RE = /[\\/](?:apps[\\/](?:web|worker)|packages[\\/]core)[\\/]?$/i;

/**
 * Resolves relative SQLite `file:` URLs (such as `file:./autoup.db`) against the
 * monorepo root rather than individual npm workspace directories (`packages/core`,
 * `apps/web`, `apps/worker`), so `db:bootstrap`, `dev`, and `dev:worker` always
 * open the same local database file. Remote `libsql://` / `https://`, `:memory:`,
 * and absolute `file:///...` URLs are preserved as-is.
 */
export function resolveLibsqlUrl(rawUrl: string, cwdOverride?: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed.toLowerCase().startsWith("file:")) {
    return trimmed;
  }

  const withoutScheme = trimmed.slice("file:".length);
  const queryIdx = withoutScheme.indexOf("?");
  const rawPath = queryIdx >= 0 ? withoutScheme.slice(0, queryIdx) : withoutScheme;
  const query = queryIdx >= 0 ? withoutScheme.slice(queryIdx) : "";

  if (!rawPath || rawPath === ":memory:" || rawPath.startsWith("//") || rawPath.startsWith("/")) {
    return trimmed;
  }

  if (/^[a-zA-Z]:[\\/]/.test(rawPath)) {
    return `${pathToFileURL(rawPath).href}${query}`;
  }

  const fallbackCwd =
    cwdOverride ??
    (typeof process !== "undefined"
      ? process.env?.INIT_CWD?.trim() || (typeof process.cwd === "function" ? process.cwd() : "")
      : "");

  if (!fallbackCwd) {
    return trimmed;
  }

  const normalizedBase = WORKSPACE_SUFFIX_RE.test(fallbackCwd)
    ? path.resolve(fallbackCwd, "..", "..")
    : fallbackCwd;

  return `${pathToFileURL(path.resolve(normalizedBase, rawPath)).href}${query}`;
}

export function createLibsqlClient(options: LibsqlConnectionOptions): Client {
  return createClient({
    url: resolveLibsqlUrl(options.url),
    authToken: options.authToken?.trim() || undefined,
  });
}

export function createLibsqlDb(options: LibsqlConnectionOptions): AutoUpDb {
  const client = createLibsqlClient(options);
  return drizzle(client, { schema });
}
