import { createCryptoVault, type CryptoVault } from "@autoup/core/crypto";
import type { AutoUpDb } from "@autoup/core/db";
import { withRequestDb, type RequestDbRunner } from "./db";
import { getServerEnv } from "./env";

export interface OAuthEnv {
  googleClientId?: string;
  googleClientSecret?: string;
  metaAppId?: string;
  metaAppSecret?: string;
  graphApiBaseUrl?: string;
  graphApiVersion?: string;
}

export interface AppContext {
  db: AutoUpDb;
  vault: CryptoVault;
  sessionSecret: string;
  appUrl: string;
  sponsorUrl: string;
  oauthEnv: OAuthEnv;
  fetchImpl: typeof fetch;
}

let testContextOverride: AppContext | null = null;
let requestDbRunner: RequestDbRunner = withRequestDb;

export function setAppContextForTests(ctx: AppContext | null): void {
  testContextOverride = ctx;
}

export function setRequestDbRunnerForTests(runner: RequestDbRunner | null): void {
  requestDbRunner = runner ?? withRequestDb;
}

export function getPublicAppUrl(): string {
  if (testContextOverride) {
    return testContextOverride.appUrl;
  }
  return process.env.NEXT_PUBLIC_APP_URL?.trim() || "http://localhost:3000";
}

export function getSessionSecret(): string {
  if (testContextOverride) {
    return testContextOverride.sessionSecret;
  }
  const secret = process.env.AUTOUP_SESSION_SECRET?.trim();
  if (!secret) {
    throw new Error("AUTOUP_SESSION_SECRET environment variable is required");
  }
  return secret;
}

export async function withAppContext<T>(
  fn: (ctx: AppContext) => Promise<T>
): Promise<T> {
  if (testContextOverride) {
    return fn(testContextOverride);
  }

  const env = getServerEnv();
  const vault = createCryptoVault(env.masterKey);
  const oauthEnv: OAuthEnv = {
    googleClientId: env.googleClientId,
    googleClientSecret: env.googleClientSecret,
    metaAppId: env.metaAppId,
    metaAppSecret: env.metaAppSecret,
    graphApiBaseUrl: env.graphApiBaseUrl,
    graphApiVersion: env.graphApiVersion,
  };
  const fetchImpl = globalThis.fetch.bind(globalThis);

  return requestDbRunner(
    { url: env.databaseUrl, authToken: env.databaseAuthToken },
    (db) =>
      fn({
        db,
        vault,
        sessionSecret: env.sessionSecret,
        appUrl: env.appUrl,
        sponsorUrl: env.sponsorUrl,
        oauthEnv,
        fetchImpl,
      })
  );
}
