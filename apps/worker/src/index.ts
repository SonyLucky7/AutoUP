import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { sql } from "drizzle-orm";
import { createCryptoVault } from "@autoup/core/crypto";
import { createLibsqlDb, isLocalLibsqlUrl } from "@autoup/core/db";
import type { R2Config } from "@autoup/core/media";
import type { OAuthEnv } from "./oauth.js";
import { runWorkerTick, type WorkerDeps } from "./runner.js";

export * from "./oauth.js";
export * from "./runner.js";

const DEFAULT_POLL_MS = 15_000;
const DEFAULT_BATCH_SIZE = 5;
const DEFAULT_STALE_LOCK_MINUTES = 15;

export interface WorkerRuntimeConfig {
  databaseUrl: string;
  databaseAuthToken?: string;
  masterKey: string;
  workerId: string;
  pollMs: number;
  once: boolean;
  deps: WorkerDeps;
}

function parsePositiveInt(raw: string | undefined, fallback: number, name: string): number {
  if (!raw?.trim()) {
    return fallback;
  }
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new RangeError(`${name} must be a positive integer`);
  }
  return parsed;
}

function readR2Config(env: NodeJS.ProcessEnv): R2Config | undefined {
  const endpoint = env.R2_ENDPOINT?.trim();
  const bucket = env.R2_BUCKET?.trim();
  const accessKeyId = env.R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.R2_SECRET_ACCESS_KEY?.trim();
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
    return undefined;
  }
  return {
    endpoint,
    region: env.R2_REGION?.trim() || "auto",
    bucket,
    accessKeyId,
    secretAccessKey,
    publicBaseUrl: env.R2_PUBLIC_BASE_URL?.trim() || undefined,
  };
}

export function loadWorkerConfig(
  env: NodeJS.ProcessEnv = process.env,
  argv: string[] = process.argv.slice(2)
): WorkerRuntimeConfig {
  const databaseUrl = (env.TURSO_DATABASE_URL ?? env.DATABASE_URL)?.trim();
  if (!databaseUrl) {
    throw new Error("TURSO_DATABASE_URL (or DATABASE_URL) is required");
  }
  const databaseAuthToken = env.TURSO_AUTH_TOKEN?.trim() || undefined;
  const masterKey = env.AUTOUP_MASTER_KEY?.trim();
  if (!masterKey) {
    throw new Error("AUTOUP_MASTER_KEY is required");
  }

  const oauthEnv: OAuthEnv = {
    googleClientId: env.GOOGLE_CLIENT_ID?.trim() || undefined,
    googleClientSecret: env.GOOGLE_CLIENT_SECRET?.trim() || undefined,
    metaAppId: env.META_APP_ID?.trim() || undefined,
    metaAppSecret: env.META_APP_SECRET?.trim() || undefined,
  };

  return {
    databaseUrl,
    databaseAuthToken,
    masterKey,
    workerId: env.WORKER_ID?.trim() || `worker-${os.hostname()}-${process.pid}`,
    pollMs: parsePositiveInt(env.WORKER_POLL_MS, DEFAULT_POLL_MS, "WORKER_POLL_MS"),
    once: argv.includes("--once"),
    deps: {
      oauthEnv,
      r2Config: readR2Config(env),
      batchSize: parsePositiveInt(env.WORKER_BATCH_SIZE, DEFAULT_BATCH_SIZE, "WORKER_BATCH_SIZE"),
      staleLockMinutes: parsePositiveInt(
        env.WORKER_STALE_LOCK_MINUTES,
        DEFAULT_STALE_LOCK_MINUTES,
        "WORKER_STALE_LOCK_MINUTES"
      ),
    },
  };
}

function waitForIntervalOrSignal(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function closeDbClient(db: unknown): Promise<void> {
  const client = (db as { $client?: { close?: () => void | Promise<void> } }).$client;
  if (typeof client?.close === "function") {
    try {
      await Promise.resolve(client.close());
    } catch {
      // Ignore shutdown close errors.
    }
  }
}

async function main(): Promise<void> {
  const config = loadWorkerConfig();
  const db = createLibsqlDb({
    url: config.databaseUrl,
    authToken: config.databaseAuthToken,
  });
  const vault = createCryptoVault(config.masterKey);

  if (isLocalLibsqlUrl(config.databaseUrl)) {
    await db.run(sql`PRAGMA foreign_keys = ON`);
  }

  if (config.once) {
    try {
      const processed = await runWorkerTick(db, vault, config.workerId, config.deps);
      console.log(`[worker] ${config.workerId} completed single tick (${processed} job(s) processed)`);
    } finally {
      await closeDbClient(db);
    }
    return;
  }

  const controller = new AbortController();
  const onSignal = (signal: NodeJS.Signals): void => {
    if (!controller.signal.aborted) {
      console.log(`[worker] received ${signal}, shutting down after current tick`);
      controller.abort();
    }
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  console.log(`[worker] ${config.workerId} started (pollMs=${config.pollMs})`);
  try {
    while (!controller.signal.aborted) {
      try {
        const processed = await runWorkerTick(db, vault, config.workerId, config.deps);
        if (processed > 0) {
          console.log(`[worker] ${config.workerId} processed ${processed} job(s)`);
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error(`[worker] tick failed: ${message}`);
      }
      await waitForIntervalOrSignal(config.pollMs, controller.signal);
    }
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    await closeDbClient(db);
    console.log(`[worker] ${config.workerId} stopped`);
  }
}

const isEntrypoint =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  main().catch((err) => {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[worker] fatal startup error: ${message}`);
    process.exitCode = 1;
  });
}
