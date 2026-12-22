import { timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import { platformConnections } from "@autoup/core/db";
import {
  clearOAuthStateCookie,
  OAUTH_STATE_COOKIE_NAME,
  parseCookies,
  requireOwnedWorkspace,
  verifyOAuthState,
} from "@/lib/auth";
import { getPublicAppUrl, getSessionSecret, withAppContext } from "@/lib/context";
import {
  buildOAuthRedirectUri,
  findConnectionForPlatform,
  getMetaGraphBase,
  GOOGLE_TOKEN_URL,
  isOAuthProvider,
  resolveOAuthAppCredentials,
} from "@/lib/oauth";
import { asNonEmptyString, isRecord, redactText } from "@/lib/validation";

const DEFAULT_GOOGLE_EXPIRES_IN = 3600;
const DEFAULT_META_SHORT_EXPIRES_IN = 3600;
const DEFAULT_META_LONG_EXPIRES_IN = 5_184_000;

function statesMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

interface MetaPageAccount {
  id?: unknown;
  name?: unknown;
  access_token?: unknown;
  instagram_business_account?: {
    id?: unknown;
    username?: unknown;
  };
}

export async function GET(
  request: Request,
  context: { params: Promise<{ provider: string }> }
): Promise<Response> {
  // Validate provider, code, and HMAC state cookie BEFORE opening a database connection.
  const clearCookie = clearOAuthStateCookie(getPublicAppUrl());

  const { provider } = await context.params;
  if (!isOAuthProvider(provider)) {
    return Response.json(
      { error: "Unsupported OAuth provider" },
      { status: 404, headers: { "set-cookie": clearCookie } }
    );
  }

  const url = new URL(request.url);
  const oauthError = asNonEmptyString(url.searchParams.get("error"));
  if (oauthError) {
    const desc = asNonEmptyString(url.searchParams.get("error_description")) ?? oauthError;
    return Response.json(
      { error: `OAuth authorization failed: ${desc}` },
      { status: 400, headers: { "set-cookie": clearCookie } }
    );
  }

  const code = asNonEmptyString(url.searchParams.get("code"));
  const stateParam = asNonEmptyString(url.searchParams.get("state"));
  const cookies = parseCookies(request.headers.get("cookie"));
  const stateCookie = cookies[OAUTH_STATE_COOKIE_NAME];

  if (!stateParam || !stateCookie || !statesMatch(stateParam, stateCookie)) {
    return Response.json(
      { error: "Invalid or mismatched OAuth state" },
      { status: 400, headers: { "set-cookie": clearCookie } }
    );
  }

  const statePayload = verifyOAuthState(stateParam, getSessionSecret());
  if (!statePayload || statePayload.provider !== provider) {
    return Response.json(
      { error: "Invalid or expired OAuth state" },
      { status: 400, headers: { "set-cookie": clearCookie } }
    );
  }

  if (!code) {
    return Response.json(
      { error: "Missing authorization code" },
      { status: 400, headers: { "set-cookie": clearCookie } }
    );
  }

  return withAppContext(async (ctx) => {
    const owned = await requireOwnedWorkspace(
      ctx.db,
      statePayload.userId,
      statePayload.workspaceId
    );
    if (!owned.ok) {
      return Response.json(
        { error: owned.error },
        { status: owned.status, headers: { "set-cookie": clearCookie } }
      );
    }

    const existing = await findConnectionForPlatform(
      ctx,
      statePayload.workspaceId,
      statePayload.platform
    );
    const { clientId, clientSecret } = resolveOAuthAppCredentials(provider, ctx, existing);
    if (!clientId || !clientSecret) {
      return Response.json(
        { error: "Missing OAuth client credentials for token exchange" },
        { status: 400, headers: { "set-cookie": clearCookie } }
      );
    }

    const redirectUri = buildOAuthRedirectUri(ctx.appUrl, provider);
    const secretsToRedact = [clientSecret, code];

    let credentialsPayload: Record<string, string>;
    let tokenExpiresAt: Date;
    let accountLabel: string;
    let externalAccountId: string;

    if (provider === "google") {
      const body = new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
      }).toString();

      let res: Response;
      try {
        res = await ctx.fetchImpl(GOOGLE_TOKEN_URL, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return Response.json(
          { error: `Google token exchange failed: ${redactText(msg, secretsToRedact)}` },
          { status: 502, headers: { "set-cookie": clearCookie } }
        );
      }

      const rawText = await res.text().catch(() => "");
      if (!res.ok) {
        return Response.json(
          {
            error: `Google token exchange returned HTTP ${res.status}: ${redactText(rawText, secretsToRedact).slice(0, 200)}`,
          },
          { status: 502, headers: { "set-cookie": clearCookie } }
        );
      }

      let parsed: Record<string, unknown> = {};
      try {
        const json: unknown = JSON.parse(rawText);
        if (isRecord(json)) parsed = json;
      } catch {
        return Response.json(
          { error: "Google token exchange returned invalid JSON" },
          { status: 502, headers: { "set-cookie": clearCookie } }
        );
      }

      const accessToken = asNonEmptyString(parsed.access_token);
      if (!accessToken) {
        return Response.json(
          { error: "Google token response did not include access_token" },
          { status: 502, headers: { "set-cookie": clearCookie } }
        );
      }
      secretsToRedact.push(accessToken);

      const refreshToken = asNonEmptyString(parsed.refresh_token);
      const expiresIn =
        typeof parsed.expires_in === "number" &&
        Number.isFinite(parsed.expires_in) &&
        parsed.expires_in > 0
          ? parsed.expires_in
          : DEFAULT_GOOGLE_EXPIRES_IN;
      tokenExpiresAt = new Date(Date.now() + expiresIn * 1000);

      credentialsPayload = {
        accessToken,
        tokenExpiresAt: tokenExpiresAt.toISOString(),
      };
      if (refreshToken) {
        credentialsPayload.refreshToken = refreshToken;
      }
      const scope = asNonEmptyString(parsed.scope);
      if (scope) {
        credentialsPayload.scope = scope;
      }

      externalAccountId = existing?.externalAccountId || `${statePayload.platform}-oauth`;
      accountLabel =
        existing?.accountLabel ||
        (statePayload.platform === "youtube" ? "YouTube Channel" : "Google Drive");
    } else {
      const graphBase = getMetaGraphBase(ctx);
      const shortUrl = new URL(`${graphBase}/oauth/access_token`);
      shortUrl.searchParams.set("client_id", clientId);
      shortUrl.searchParams.set("redirect_uri", redirectUri);
      shortUrl.searchParams.set("client_secret", clientSecret);
      shortUrl.searchParams.set("code", code);

      let shortRes: Response;
      try {
        shortRes = await ctx.fetchImpl(shortUrl.toString(), { method: "GET" });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return Response.json(
          { error: `Meta token exchange failed: ${redactText(msg, secretsToRedact)}` },
          { status: 502, headers: { "set-cookie": clearCookie } }
        );
      }

      const shortRaw = await shortRes.text().catch(() => "");
      if (!shortRes.ok) {
        return Response.json(
          {
            error: `Meta token exchange returned HTTP ${shortRes.status}: ${redactText(shortRaw, secretsToRedact).slice(0, 200)}`,
          },
          { status: 502, headers: { "set-cookie": clearCookie } }
        );
      }

      let shortParsed: Record<string, unknown> = {};
      try {
        const json: unknown = JSON.parse(shortRaw);
        if (isRecord(json)) shortParsed = json;
      } catch {
        return Response.json(
          { error: "Meta token exchange returned invalid JSON" },
          { status: 502, headers: { "set-cookie": clearCookie } }
        );
      }

      let accessToken = asNonEmptyString(shortParsed.access_token);
      if (!accessToken) {
        return Response.json(
          { error: "Meta token response did not include access_token" },
          { status: 502, headers: { "set-cookie": clearCookie } }
        );
      }
      secretsToRedact.push(accessToken);

      let expiresIn =
        typeof shortParsed.expires_in === "number" &&
        Number.isFinite(shortParsed.expires_in) &&
        shortParsed.expires_in > 0
          ? shortParsed.expires_in
          : DEFAULT_META_SHORT_EXPIRES_IN;

      // Exchange short-lived user token for a 60-day long-lived token.
      const exchangeUrl = new URL(`${graphBase}/oauth/access_token`);
      exchangeUrl.searchParams.set("grant_type", "fb_exchange_token");
      exchangeUrl.searchParams.set("client_id", clientId);
      exchangeUrl.searchParams.set("client_secret", clientSecret);
      exchangeUrl.searchParams.set("fb_exchange_token", accessToken);

      try {
        const longRes = await ctx.fetchImpl(exchangeUrl.toString(), { method: "GET" });
        if (longRes.ok) {
          const longJson: unknown = await longRes.json();
          if (isRecord(longJson)) {
            const longToken = asNonEmptyString(longJson.access_token);
            if (longToken) {
              accessToken = longToken;
              secretsToRedact.push(longToken);
              expiresIn =
                typeof longJson.expires_in === "number" &&
                Number.isFinite(longJson.expires_in) &&
                longJson.expires_in > 0
                  ? longJson.expires_in
                  : DEFAULT_META_LONG_EXPIRES_IN;
            }
          }
        }
      } catch {
        // Keep the short-lived token and its 1-hour fallback expiry if exchange fails transiently.
      }

      tokenExpiresAt = new Date(Date.now() + expiresIn * 1000);
      credentialsPayload = {
        accessToken,
        tokenExpiresAt: tokenExpiresAt.toISOString(),
      };

      let pageId: string | undefined;
      let pageName: string | undefined;
      let pageAccessToken: string | undefined;
      let igUserId: string | undefined;
      let igUsername: string | undefined;

      try {
        const accountsUrl = new URL(`${graphBase}/me/accounts`);
        accountsUrl.searchParams.set(
          "fields",
          "id,name,access_token,instagram_business_account{id,username}"
        );
        accountsUrl.searchParams.set("access_token", accessToken);
        const accountsRes = await ctx.fetchImpl(accountsUrl.toString(), { method: "GET" });
        if (accountsRes.ok) {
          const accountsJson: unknown = await accountsRes.json();
          if (isRecord(accountsJson) && Array.isArray(accountsJson.data)) {
            const pages = accountsJson.data as MetaPageAccount[];
            const preferred =
              statePayload.platform === "instagram"
                ? pages.find((p) => asNonEmptyString(p.instagram_business_account?.id)) ?? pages[0]
                : pages[0];
            if (preferred) {
              pageId = asNonEmptyString(preferred.id);
              pageName = asNonEmptyString(preferred.name);
              pageAccessToken = asNonEmptyString(preferred.access_token);
              igUserId = asNonEmptyString(preferred.instagram_business_account?.id);
              igUsername = asNonEmptyString(preferred.instagram_business_account?.username);
            }
          }
        }
      } catch {
        // Account discovery is best-effort; user can still fill IDs manually in BYOK panel.
      }

      if (pageId) credentialsPayload.pageId = pageId;
      if (pageAccessToken) credentialsPayload.pageAccessToken = pageAccessToken;
      if (igUserId) credentialsPayload.igUserId = igUserId;

      if (statePayload.platform === "instagram") {
        externalAccountId = igUserId ?? pageId ?? existing?.externalAccountId ?? "instagram-oauth";
        accountLabel = igUsername
          ? `@${igUsername.replace(/^@/, "")}`
          : pageName ?? existing?.accountLabel ?? "Instagram Account";
      } else {
        externalAccountId = pageId ?? existing?.externalAccountId ?? "facebook-oauth";
        accountLabel = pageName ?? existing?.accountLabel ?? "Facebook Page";
      }
    }

    const encrypted = ctx.vault.encryptJson(credentialsPayload);
    const now = new Date();
    if (existing) {
      await ctx.db
        .update(platformConnections)
        .set({
          authMode: "oauth",
          status: "CONNECTED",
          accountLabel,
          externalAccountId,
          credentialsEncrypted: encrypted,
          tokenExpiresAt,
          lastError: null,
          updatedAt: now,
        })
        .where(eq(platformConnections.id, existing.id));
    } else {
      await ctx.db.insert(platformConnections).values({
        workspaceId: statePayload.workspaceId,
        platform: statePayload.platform,
        authMode: "oauth",
        status: "CONNECTED",
        accountLabel,
        externalAccountId,
        credentialsEncrypted: encrypted,
        byokAppConfigEncrypted: null,
        tokenExpiresAt,
        lastError: null,
        updatedAt: now,
      });
    }

    const successUrl = new URL("/connections", ctx.appUrl);
    successUrl.searchParams.set("workspaceId", statePayload.workspaceId);
    successUrl.searchParams.set("connected", statePayload.platform);

    return new Response(null, {
      status: 302,
      headers: {
        location: successUrl.toString(),
        "set-cookie": clearCookie,
      },
    });
  });
}
