import { and, desc, eq } from "drizzle-orm";
import {
  platformConnections,
  type AuthMode,
  type ConnectionStatus,
} from "@autoup/core/db";
import { requireOwnedWorkspace, withAuthContext } from "@/lib/auth";
import { buildOAuthRedirectUri } from "@/lib/oauth";
import {
  asNonEmptyString,
  isPlatformType,
  isRecord,
  maskConnection,
  readJsonBody,
} from "@/lib/validation";

const ALLOWED_GOOGLE_TOKEN_HOSTS = new Set([
  "oauth2.googleapis.com",
  "accounts.google.com",
]);

function parseServiceAccount(raw: unknown):
  | { ok: true; value: { client_email: string; private_key: string; token_uri?: string } }
  | { ok: false; error: string } {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      return { ok: false, error: "serviceAccount must be valid JSON" };
    }
  }
  if (!isRecord(obj)) {
    return {
      ok: false,
      error: "serviceAccount must be an object with client_email and private_key",
    };
  }
  const clientEmail = asNonEmptyString(obj.client_email);
  const privateKey = asNonEmptyString(obj.private_key);
  if (!clientEmail || !privateKey) {
    return { ok: false, error: "Service account JSON requires client_email and private_key" };
  }
  const tokenUri = asNonEmptyString(obj.token_uri);
  if (tokenUri) {
    try {
      const parsed = new URL(tokenUri);
      if (parsed.protocol !== "https:") {
        return { ok: false, error: "Service account token_uri must use https://" };
      }
      if (!ALLOWED_GOOGLE_TOKEN_HOSTS.has(parsed.hostname.toLowerCase())) {
        return {
          ok: false,
          error:
            "Service account token_uri must use an allowed Google OAuth host (oauth2.googleapis.com or accounts.google.com)",
        };
      }
    } catch {
      return { ok: false, error: "Service account token_uri must be a valid URL" };
    }
  }
  return {
    ok: true,
    value: {
      client_email: clientEmail,
      private_key: privateKey,
      ...(tokenUri ? { token_uri: tokenUri } : {}),
    },
  };
}

function extractByokAppConfig(body: Record<string, unknown>): Record<string, string> | null {
  const clientId = asNonEmptyString(body.clientId) ?? asNonEmptyString(body.googleClientId);
  const clientSecret =
    asNonEmptyString(body.clientSecret) ?? asNonEmptyString(body.googleClientSecret);
  const appId = asNonEmptyString(body.appId) ?? asNonEmptyString(body.metaAppId);
  const appSecret = asNonEmptyString(body.appSecret) ?? asNonEmptyString(body.metaAppSecret);

  const config: Record<string, string> = {};
  if (clientId) config.clientId = clientId;
  if (clientSecret) config.clientSecret = clientSecret;
  if (appId) config.appId = appId;
  if (appSecret) config.appSecret = appSecret;

  return Object.keys(config).length > 0 ? config : null;
}

export async function GET(request: Request): Promise<Response> {
  return withAuthContext(request, async (ctx, user) => {

    const url = new URL(request.url);
    const workspaceId = asNonEmptyString(url.searchParams.get("workspaceId"));
    if (!workspaceId) {
      return Response.json({ error: "workspaceId query parameter is required" }, { status: 400 });
    }

    const owned = await requireOwnedWorkspace(ctx.db, user.id, workspaceId);
    if (!owned.ok) {
      return Response.json({ error: owned.error }, { status: owned.status });
    }

    const rows = await ctx.db
      .select()
      .from(platformConnections)
      .where(eq(platformConnections.workspaceId, workspaceId))
      .orderBy(desc(platformConnections.updatedAt));

    return Response.json(
      {
        connections: rows.map(maskConnection),
        oauthProviders: {
          google: Boolean(ctx.oauthEnv.googleClientId && ctx.oauthEnv.googleClientSecret),
          meta: Boolean(ctx.oauthEnv.metaAppId && ctx.oauthEnv.metaAppSecret),
        },
        redirectUris: {
          google: buildOAuthRedirectUri(ctx.appUrl, "google"),
          meta: buildOAuthRedirectUri(ctx.appUrl, "meta"),
        },
      },
      {
        headers: {
          "cache-control": "no-store",
        },
      }
    );
  });
}

export async function POST(request: Request): Promise<Response> {
  return withAuthContext(request, async (ctx, user) => {

    const body = await readJsonBody(request);
    if (!body) {
      return Response.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const workspaceId = asNonEmptyString(body.workspaceId);
    if (!workspaceId) {
      return Response.json({ error: "workspaceId is required" }, { status: 400 });
    }
    if (!isPlatformType(body.platform)) {
      return Response.json({ error: "Valid platform is required" }, { status: 400 });
    }
    const platform = body.platform;

    const owned = await requireOwnedWorkspace(ctx.db, user.id, workspaceId);
    if (!owned.ok) {
      return Response.json({ error: owned.error }, { status: owned.status });
    }

    const [existing] = await ctx.db
      .select()
      .from(platformConnections)
      .where(
        and(
          eq(platformConnections.workspaceId, workspaceId),
          eq(platformConnections.platform, platform)
        )
      )
      .orderBy(desc(platformConnections.updatedAt))
      .limit(1);

    const byokAppConfig = extractByokAppConfig(body);
    let byokAppConfigEncrypted = existing?.byokAppConfigEncrypted ?? null;
    if (byokAppConfig) {
      let existingByok: Record<string, unknown> = {};
      if (existing?.byokAppConfigEncrypted) {
        try {
          const decrypted = ctx.vault.decryptJson<unknown>(existing.byokAppConfigEncrypted);
          if (!isRecord(decrypted)) {
            return Response.json(
              { error: "Stored workspace BYOK OAuth configuration is invalid" },
              { status: 500 }
            );
          }
          existingByok = decrypted;
        } catch {
          return Response.json(
            { error: "Failed to decrypt stored workspace BYOK OAuth configuration" },
            { status: 500 }
          );
        }
      }
      byokAppConfigEncrypted = ctx.vault.encryptJson({
        ...existingByok,
        ...byokAppConfig,
      });
    }

    const credentialsObj = isRecord(body.credentials) ? body.credentials : {};
    const rawServiceAccount =
      body.serviceAccount ??
      body.serviceAccountJson ??
      (body.authMode === "service_account" ? credentialsObj : undefined);

    const accessToken =
      asNonEmptyString(body.accessToken) ?? asNonEmptyString(credentialsObj.accessToken);
    const refreshToken =
      asNonEmptyString(body.refreshToken) ?? asNonEmptyString(credentialsObj.refreshToken);
    const pageAccessToken =
      asNonEmptyString(body.pageAccessToken) ?? asNonEmptyString(credentialsObj.pageAccessToken);
    const apiKey = asNonEmptyString(body.apiKey) ?? asNonEmptyString(credentialsObj.apiKey);
    const pageId = asNonEmptyString(body.pageId) ?? asNonEmptyString(credentialsObj.pageId);
    const igUserId = asNonEmptyString(body.igUserId) ?? asNonEmptyString(credentialsObj.igUserId);
    const provider = asNonEmptyString(body.provider) ?? asNonEmptyString(credentialsObj.provider);
    const graphApiVersion =
      asNonEmptyString(body.graphApiVersion) ?? asNonEmptyString(credentialsObj.graphApiVersion);

    const isServiceAccount =
      body.authMode === "service_account" || rawServiceAccount !== undefined;
    const hasToken = Boolean(accessToken || pageAccessToken || apiKey);

    if (!isServiceAccount && !hasToken && !byokAppConfig) {
      return Response.json(
        { error: "Provide credentials (token, serviceAccount, or BYOK OAuth app keys)" },
        { status: 400 }
      );
    }

    let authMode: AuthMode;
    let status: ConnectionStatus;
    let accountLabel: string;
    let externalAccountId: string;
    let credentialsEncrypted: string;
    let tokenExpiresAt: Date | null = existing?.tokenExpiresAt ?? null;
    let lastError: string | null = null;

    if (isServiceAccount) {
      const parsedSa = parseServiceAccount(rawServiceAccount);
      if (!parsedSa.ok) {
        return Response.json({ error: parsedSa.error }, { status: 400 });
      }
      authMode = "service_account";
      status = "CONNECTED";
      accountLabel = asNonEmptyString(body.accountLabel) ?? parsedSa.value.client_email;
      externalAccountId =
        asNonEmptyString(body.externalAccountId) ?? parsedSa.value.client_email;
      credentialsEncrypted = ctx.vault.encryptJson(parsedSa.value);
      tokenExpiresAt = null;
    } else if (hasToken) {
      const tokenPayload: Record<string, string> = {};
      if (accessToken) tokenPayload.accessToken = accessToken;
      if (refreshToken) tokenPayload.refreshToken = refreshToken;
      if (pageAccessToken) tokenPayload.pageAccessToken = pageAccessToken;
      if (apiKey) tokenPayload.apiKey = apiKey;
      if (pageId) tokenPayload.pageId = pageId;
      if (igUserId) tokenPayload.igUserId = igUserId;
      if (provider) tokenPayload.provider = provider;
      if (graphApiVersion) tokenPayload.graphApiVersion = graphApiVersion;

      authMode = "byok_token";
      status = "CONNECTED";
      externalAccountId =
        asNonEmptyString(body.externalAccountId) ??
        igUserId ??
        pageId ??
        existing?.externalAccountId ??
        `${platform}-byok`;
      accountLabel =
        asNonEmptyString(body.accountLabel) ??
        existing?.accountLabel ??
        `${platform} (${externalAccountId})`;
      credentialsEncrypted = ctx.vault.encryptJson(tokenPayload);
      tokenExpiresAt = null;
    } else {
      // Only BYOK OAuth app credentials supplied; preserve existing token state if present.
      authMode = existing?.authMode ?? "oauth";
      status = existing?.status ?? "DISCONNECTED";
      accountLabel =
        asNonEmptyString(body.accountLabel) ?? existing?.accountLabel ?? `${platform} (OAuth App)`;
      externalAccountId =
        asNonEmptyString(body.externalAccountId) ?? existing?.externalAccountId ?? "";
      credentialsEncrypted = existing?.credentialsEncrypted ?? "";
      lastError = existing?.lastError ?? null;
    }

    const now = new Date();
    if (existing) {
      const [updated] = await ctx.db
        .update(platformConnections)
        .set({
          authMode,
          status,
          accountLabel,
          externalAccountId,
          credentialsEncrypted,
          byokAppConfigEncrypted,
          tokenExpiresAt,
          lastError,
          updatedAt: now,
        })
        .where(eq(platformConnections.id, existing.id))
        .returning();

      return Response.json({ connection: maskConnection(updated) }, { status: 200 });
    }

    const [created] = await ctx.db
      .insert(platformConnections)
      .values({
        workspaceId,
        platform,
        authMode,
        status,
        accountLabel,
        externalAccountId,
        credentialsEncrypted,
        byokAppConfigEncrypted,
        tokenExpiresAt,
        lastError,
        updatedAt: now,
      })
      .returning();

    return Response.json({ connection: maskConnection(created) }, { status: 201 });
  });
}

export async function DELETE(request: Request): Promise<Response> {
  return withAuthContext(request, async (ctx, user) => {

    const url = new URL(request.url);
    const connectionId = asNonEmptyString(url.searchParams.get("id"));
    const workspaceId = asNonEmptyString(url.searchParams.get("workspaceId"));
    if (!connectionId || !workspaceId) {
      return Response.json(
        { error: "Both id and workspaceId query parameters are required" },
        { status: 400 }
      );
    }

    const owned = await requireOwnedWorkspace(ctx.db, user.id, workspaceId);
    if (!owned.ok) {
      return Response.json({ error: owned.error }, { status: owned.status });
    }

    const [existing] = await ctx.db
      .select()
      .from(platformConnections)
      .where(
        and(
          eq(platformConnections.id, connectionId),
          eq(platformConnections.workspaceId, workspaceId)
        )
      )
      .limit(1);

    if (!existing) {
      return Response.json({ error: "Connection not found" }, { status: 404 });
    }

    const [updated] = await ctx.db
      .update(platformConnections)
      .set({
        status: "DISCONNECTED",
        credentialsEncrypted: "",
        tokenExpiresAt: null,
        lastError: null,
        updatedAt: new Date(),
      })
      .where(eq(platformConnections.id, existing.id))
      .returning();

    return Response.json({ connection: maskConnection(updated) });
  });
}
