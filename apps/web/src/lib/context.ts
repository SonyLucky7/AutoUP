import { createCryptoVault, type CryptoVault } from "@autoup/core/crypto";
import type { AutoUpDb } from "@autoup/core/db";
import { getDb } from "./db";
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

export function setAppContextForTests(ctx: AppContext | null): void {
  testContextOverride = ctx;
}

export function getAppContext(): AppContext {
  if (testContextOverride) {
    return testContextOverride;
  }

  const env = getServerEnv();
  return {
    db: getDb(env.databaseUrl),
    vault: createCryptoVault(env.masterKey),
    sessionSecret: env.sessionSecret,
    appUrl: env.appUrl,
    sponsorUrl: env.sponsorUrl,
    oauthEnv: {
      googleClientId: env.googleClientId,
      googleClientSecret: env.googleClientSecret,
      metaAppId: env.metaAppId,
      metaAppSecret: env.metaAppSecret,
      graphApiBaseUrl: env.graphApiBaseUrl,
      graphApiVersion: env.graphApiVersion,
    },
    fetchImpl: globalThis.fetch.bind(globalThis),
  };
}
