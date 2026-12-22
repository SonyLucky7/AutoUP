import { and, desc, eq } from "drizzle-orm";
import { platformConnections, type ConnectionRow } from "@autoup/core/db";
import type { AppContext } from "./context";
import { asNonEmptyString, isRecord } from "./validation";

export type OAuthProvider = "google" | "meta";
export type OAuthPlatform = "youtube" | "gdrive" | "instagram" | "facebook";

export const GOOGLE_AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const DEFAULT_GRAPH_BASE_URL = "https://graph.facebook.com";
export const DEFAULT_GRAPH_VERSION = "v22.0";

export const GOOGLE_SCOPES: Record<"youtube" | "gdrive", string> = {
  youtube: "https://www.googleapis.com/auth/youtube.upload",
  gdrive: "https://www.googleapis.com/auth/drive.readonly",
};

export const META_SCOPES = [
  "instagram_basic",
  "instagram_content_publish",
  "pages_show_list",
  "pages_read_engagement",
  "pages_manage_posts",
].join(",");

export interface ByokAppConfig {
  clientId?: string;
  clientSecret?: string;
  appId?: string;
  appSecret?: string;
  [key: string]: unknown;
}

export function isOAuthProvider(value: string): value is OAuthProvider {
  return value === "google" || value === "meta";
}

export function resolveOAuthPlatform(
  provider: OAuthProvider,
  rawPlatform: string | null
): OAuthPlatform | null {
  if (provider === "google") {
    if (!rawPlatform || rawPlatform === "youtube") return "youtube";
    if (rawPlatform === "gdrive") return "gdrive";
    return null;
  }
  if (!rawPlatform || rawPlatform === "instagram") return "instagram";
  if (rawPlatform === "facebook") return "facebook";
  return null;
}

export async function findConnectionForPlatform(
  ctx: AppContext,
  workspaceId: string,
  platform: OAuthPlatform
): Promise<ConnectionRow | null> {
  const [row] = await ctx.db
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
  return row ?? null;
}

export function resolveOAuthAppCredentials(
  provider: OAuthProvider,
  ctx: AppContext,
  existing: ConnectionRow | null
): { clientId?: string; clientSecret?: string } {
  let byok: ByokAppConfig | undefined;
  if (existing?.byokAppConfigEncrypted) {
    let decrypted: unknown;
    try {
      decrypted = ctx.vault.decryptJson<unknown>(existing.byokAppConfigEncrypted);
    } catch {
      throw new Error("Failed to decrypt workspace BYOK OAuth app configuration");
    }
    if (!isRecord(decrypted)) {
      throw new Error("Invalid workspace BYOK OAuth app configuration");
    }
    byok = decrypted as ByokAppConfig;
  }

  if (provider === "google") {
    const byokId = asNonEmptyString(byok?.clientId) ?? asNonEmptyString(byok?.googleClientId);
    const byokSecret =
      asNonEmptyString(byok?.clientSecret) ?? asNonEmptyString(byok?.googleClientSecret);
    if (byokId || byokSecret) {
      return {
        clientId: byokId,
        clientSecret: byokSecret,
      };
    }
    return {
      clientId: ctx.oauthEnv.googleClientId,
      clientSecret: ctx.oauthEnv.googleClientSecret,
    };
  }

  const byokId = asNonEmptyString(byok?.appId) ?? asNonEmptyString(byok?.metaAppId);
  const byokSecret =
    asNonEmptyString(byok?.appSecret) ?? asNonEmptyString(byok?.metaAppSecret);
  if (byokId || byokSecret) {
    return {
      clientId: byokId,
      clientSecret: byokSecret,
    };
  }
  return {
    clientId: ctx.oauthEnv.metaAppId,
    clientSecret: ctx.oauthEnv.metaAppSecret,
  };
}

export function buildOAuthRedirectUri(appUrl: string, provider: OAuthProvider): string {
  return `${appUrl.replace(/\/+$/, "")}/api/oauth/${provider}/callback`;
}

export function getMetaGraphBase(ctx: AppContext): string {
  const base = (ctx.oauthEnv.graphApiBaseUrl ?? DEFAULT_GRAPH_BASE_URL).replace(/\/+$/, "");
  const version = (ctx.oauthEnv.graphApiVersion ?? DEFAULT_GRAPH_VERSION).replace(
    /^\/+|\/+$/g,
    ""
  );
  return `${base}/${version}`;
}
