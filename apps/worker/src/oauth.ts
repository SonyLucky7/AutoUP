import { eq } from "drizzle-orm";
import type { CryptoVault } from "@autoup/core/crypto";
import {
  platformConnections,
  type AutoUpDb,
  type ConnectionRow,
} from "@autoup/core/db";
import { getServiceAccountAccessToken } from "@autoup/core/media";
import {
  DEFAULT_GRAPH_API_BASE_URL,
  DEFAULT_GRAPH_API_VERSION,
  parseJsonObject,
  parseMetaApiError,
  PlatformApiError,
  redactSecrets,
} from "@autoup/core/adapters";

const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const GOOGLE_REFRESH_WINDOW_MS = 10 * 60 * 1000;
const META_REFRESH_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_GOOGLE_EXPIRES_IN_SECONDS = 3600;
const DEFAULT_META_EXPIRES_IN_SECONDS = 5_184_000;

export interface OAuthEnv {
  googleClientId?: string;
  googleClientSecret?: string;
  metaAppId?: string;
  metaAppSecret?: string;
  graphApiBaseUrl?: string;
  graphApiVersion?: string;
}

export interface DecryptedCredentials {
  accessToken?: string;
  refreshToken?: string;
  pageAccessToken?: string;
  igUserId?: string;
  pageId?: string;
  graphApiVersion?: string;
  tokenExpiresAt?: string;
  client_email?: string;
  private_key?: string;
  token_uri?: string;
  scope?: string;
  [key: string]: unknown;
}

export interface ByokAppConfig {
  clientId?: string;
  clientSecret?: string;
  appId?: string;
  appSecret?: string;
  googleClientId?: string;
  googleClientSecret?: string;
  metaAppId?: string;
  metaAppSecret?: string;
  [key: string]: unknown;
}

export interface FreshConnectionCredentials {
  accessToken?: string;
  pageAccessToken?: string;
  igUserId?: string;
  pageId?: string;
  graphApiVersion?: string;
  tokenExpiresAt: Date | null;
  refreshed: boolean;
  raw: DecryptedCredentials;
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function resolveExpiryDate(conn: ConnectionRow, raw: DecryptedCredentials): Date | null {
  if (conn.tokenExpiresAt instanceof Date && !Number.isNaN(conn.tokenExpiresAt.getTime())) {
    return conn.tokenExpiresAt;
  }
  const rawExpiry = asNonEmptyString(raw.tokenExpiresAt);
  if (rawExpiry) {
    const parsed = new Date(rawExpiry);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed;
    }
  }
  return null;
}

function buildResult(
  conn: ConnectionRow,
  raw: DecryptedCredentials,
  accessToken: string | undefined,
  tokenExpiresAt: Date | null,
  refreshed: boolean
): FreshConnectionCredentials {
  return {
    accessToken,
    pageAccessToken: asNonEmptyString(raw.pageAccessToken),
    igUserId:
      asNonEmptyString(raw.igUserId) ??
      (conn.platform === "instagram" ? asNonEmptyString(conn.externalAccountId) : undefined),
    pageId:
      asNonEmptyString(raw.pageId) ??
      (conn.platform === "facebook" ? asNonEmptyString(conn.externalAccountId) : undefined),
    graphApiVersion: asNonEmptyString(raw.graphApiVersion),
    tokenExpiresAt,
    refreshed,
    raw,
  };
}

function parseGoogleOAuthError(status: number, rawBody: string, secrets: string[]): PlatformApiError {
  const parsed = parseJsonObject(rawBody);
  const reason = asNonEmptyString(parsed?.error);
  const description = asNonEmptyString(parsed?.error_description);
  const detail =
    description && reason
      ? `${reason}: ${description}`
      : description ?? reason ?? (rawBody.trim() || `Google OAuth returned HTTP ${status}`);
  return new PlatformApiError({
    status,
    reason,
    message: `Google OAuth token refresh failed (HTTP ${status}): ${detail}`,
    secrets,
  });
}

function decryptSafely<T>(vault: CryptoVault, encoded: string, label: string): T {
  try {
    return vault.decryptJson<T>(encoded);
  } catch {
    throw new Error(`Failed to decrypt ${label}`);
  }
}

function resolveCredentialPair(
  byokId: string | undefined,
  byokSecret: string | undefined,
  envId: string | undefined,
  envSecret: string | undefined
): { id?: string; secret?: string } {
  if (byokId || byokSecret) {
    if (!byokId || !byokSecret) {
      throw new Error(
        "Incomplete workspace BYOK OAuth credentials: both client/app ID and secret are required"
      );
    }
    return { id: byokId, secret: byokSecret };
  }
  if (envId && envSecret) {
    return { id: envId, secret: envSecret };
  }
  return {};
}

export async function ensureFreshConnectionCredentials(
  db: AutoUpDb,
  vault: CryptoVault,
  conn: ConnectionRow,
  oauthEnv: OAuthEnv,
  fetchImpl: typeof fetch = globalThis.fetch
): Promise<FreshConnectionCredentials> {
  const raw = decryptSafely<DecryptedCredentials>(
    vault,
    conn.credentialsEncrypted,
    `credentials for connection ${conn.id}`
  );
  const byok = conn.byokAppConfigEncrypted
    ? decryptSafely<ByokAppConfig>(
        vault,
        conn.byokAppConfigEncrypted,
        `BYOK app config for connection ${conn.id}`
      )
    : undefined;

  const existingAccessToken = asNonEmptyString(raw.accessToken);
  const expiresAt = resolveExpiryDate(conn, raw);
  const nowMs = Date.now();

  if (conn.authMode === "service_account") {
    const clientEmail = asNonEmptyString(raw.client_email);
    const privateKey = asNonEmptyString(raw.private_key);
    if (!clientEmail || !privateKey) {
      throw new PlatformApiError({
        status: 401,
        message: "Service account credentials missing client_email or private_key",
      });
    }
    const defaultScope =
      conn.platform === "youtube"
        ? "https://www.googleapis.com/auth/youtube.upload"
        : "https://www.googleapis.com/auth/drive.readonly";
    const scope = asNonEmptyString(raw.scope) ?? defaultScope;
    const accessToken = await getServiceAccountAccessToken(
      {
        client_email: clientEmail,
        private_key: privateKey,
        token_uri: asNonEmptyString(raw.token_uri),
      },
      scope,
      fetchImpl
    );
    const tokenExpiresAt = new Date(nowMs + DEFAULT_GOOGLE_EXPIRES_IN_SECONDS * 1000);
    return buildResult(conn, raw, accessToken, tokenExpiresAt, true);
  }

  const isGooglePlatform = conn.platform === "youtube" || conn.platform === "gdrive";
  if (conn.authMode === "oauth" && isGooglePlatform) {
    const needsRefresh =
      !existingAccessToken ||
      (expiresAt !== null && expiresAt.getTime() - nowMs <= GOOGLE_REFRESH_WINDOW_MS);

    if (!needsRefresh) {
      return buildResult(conn, raw, existingAccessToken, expiresAt, false);
    }

    const refreshToken = asNonEmptyString(raw.refreshToken);
    const { id: clientId, secret: clientSecret } = resolveCredentialPair(
      asNonEmptyString(byok?.clientId) ?? asNonEmptyString(byok?.googleClientId),
      asNonEmptyString(byok?.clientSecret) ?? asNonEmptyString(byok?.googleClientSecret),
      asNonEmptyString(oauthEnv.googleClientId),
      asNonEmptyString(oauthEnv.googleClientSecret)
    );

    const secrets = [existingAccessToken, refreshToken, clientSecret].filter(
      (value): value is string => Boolean(value)
    );

    if (!refreshToken || !clientId || !clientSecret) {
      if (existingAccessToken && expiresAt !== null && expiresAt.getTime() > nowMs) {
        return buildResult(conn, raw, existingAccessToken, expiresAt, false);
      }
      throw new PlatformApiError({
        status: 401,
        reason: "invalid_grant",
        message: "Google OAuth token requires refresh but refreshToken or client credentials are missing",
        secrets,
      });
    }

    const body = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
    }).toString();

    let res: Response;
    try {
      res = await fetchImpl(GOOGLE_TOKEN_ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new PlatformApiError({
        status: 0,
        message: `Google OAuth refresh request failed: ${redactSecrets(msg, secrets)}`,
        secrets,
      });
    }

    const rawBody = await res.text().catch(() => "");
    if (!res.ok) {
      throw parseGoogleOAuthError(res.status, rawBody, secrets);
    }

    const parsed = parseJsonObject(rawBody);
    const newAccessToken = asNonEmptyString(parsed?.access_token);
    if (!newAccessToken) {
      throw new PlatformApiError({
        status: 502,
        message: "Google OAuth token refresh response did not include access_token",
        secrets,
      });
    }

    const expiresInSeconds =
      typeof parsed?.expires_in === "number" &&
      Number.isFinite(parsed.expires_in) &&
      parsed.expires_in > 0
        ? parsed.expires_in
        : DEFAULT_GOOGLE_EXPIRES_IN_SECONDS;
    const newExpiresAt = new Date(Date.now() + expiresInSeconds * 1000);
    const newRefreshToken = asNonEmptyString(parsed?.refresh_token) ?? refreshToken;

    const updatedRaw: DecryptedCredentials = {
      ...raw,
      accessToken: newAccessToken,
      refreshToken: newRefreshToken,
      tokenExpiresAt: newExpiresAt.toISOString(),
    };
    const encrypted = vault.encryptJson(updatedRaw);

    await db
      .update(platformConnections)
      .set({
        credentialsEncrypted: encrypted,
        tokenExpiresAt: newExpiresAt,
        updatedAt: new Date(),
      })
      .where(eq(platformConnections.id, conn.id));

    return buildResult(conn, updatedRaw, newAccessToken, newExpiresAt, true);
  }

  const isMetaPlatform = conn.platform === "instagram" || conn.platform === "facebook";
  if (conn.authMode === "oauth" && isMetaPlatform) {
    const { id: appId, secret: appSecret } = resolveCredentialPair(
      asNonEmptyString(byok?.appId) ?? asNonEmptyString(byok?.metaAppId),
      asNonEmptyString(byok?.appSecret) ?? asNonEmptyString(byok?.metaAppSecret),
      asNonEmptyString(oauthEnv.metaAppId),
      asNonEmptyString(oauthEnv.metaAppSecret)
    );

    const needsExchange =
      Boolean(existingAccessToken) &&
      Boolean(appId) &&
      Boolean(appSecret) &&
      expiresAt !== null &&
      expiresAt.getTime() - nowMs < META_REFRESH_WINDOW_MS;

    if (!needsExchange) {
      return buildResult(conn, raw, existingAccessToken, expiresAt, false);
    }

    const secrets = [existingAccessToken, asNonEmptyString(raw.pageAccessToken), appSecret].filter(
      (value): value is string => Boolean(value)
    );
    const graphBaseUrl = (oauthEnv.graphApiBaseUrl ?? DEFAULT_GRAPH_API_BASE_URL).replace(/\/+$/, "");
    const graphVersion = (
      asNonEmptyString(raw.graphApiVersion) ??
      oauthEnv.graphApiVersion ??
      DEFAULT_GRAPH_API_VERSION
    ).replace(/^\/+|\/+$/g, "");
    const exchangeUrl = new URL(`${graphBaseUrl}/${graphVersion}/oauth/access_token`);
    exchangeUrl.searchParams.set("grant_type", "fb_exchange_token");
    exchangeUrl.searchParams.set("client_id", appId!);
    exchangeUrl.searchParams.set("client_secret", appSecret!);
    exchangeUrl.searchParams.set("fb_exchange_token", existingAccessToken!);

    let res: Response;
    try {
      res = await fetchImpl(exchangeUrl.toString(), { method: "GET" });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new PlatformApiError({
        status: 0,
        message: `Meta OAuth token exchange failed: ${redactSecrets(msg, secrets)}`,
        secrets,
      });
    }

    const rawBody = await res.text().catch(() => "");
    if (!res.ok) {
      throw parseMetaApiError(res.status, rawBody, secrets);
    }

    const parsed = parseJsonObject(rawBody);
    const newAccessToken = asNonEmptyString(parsed?.access_token);
    if (!newAccessToken) {
      throw new PlatformApiError({
        status: 502,
        message: "Meta OAuth token exchange response did not include access_token",
        secrets,
      });
    }

    const expiresInSeconds =
      typeof parsed?.expires_in === "number" &&
      Number.isFinite(parsed.expires_in) &&
      parsed.expires_in > 0
        ? parsed.expires_in
        : DEFAULT_META_EXPIRES_IN_SECONDS;
    const newExpiresAt = new Date(Date.now() + expiresInSeconds * 1000);

    const updatedRaw: DecryptedCredentials = {
      ...raw,
      accessToken: newAccessToken,
      tokenExpiresAt: newExpiresAt.toISOString(),
    };
    const encrypted = vault.encryptJson(updatedRaw);

    await db
      .update(platformConnections)
      .set({
        credentialsEncrypted: encrypted,
        tokenExpiresAt: newExpiresAt,
        updatedAt: new Date(),
      })
      .where(eq(platformConnections.id, conn.id));

    return buildResult(conn, updatedRaw, newAccessToken, newExpiresAt, true);
  }

  return buildResult(conn, raw, existingAccessToken, expiresAt, false);
}
