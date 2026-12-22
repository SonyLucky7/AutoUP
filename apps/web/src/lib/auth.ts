import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import { signSessionToken, verifySessionToken } from "@autoup/core/crypto";
import { users, workspaces, type AutoUpDb, type WorkspaceRow } from "@autoup/core/db";
import { getSessionSecret, withAppContext, type AppContext } from "./context";
import { isUuid } from "./validation";

export const SESSION_COOKIE_NAME = "autoup_session";
export const OAUTH_STATE_COOKIE_NAME = "autoup_oauth_state";
export const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;
export const OAUTH_STATE_MAX_AGE_SECONDS = 600;

export interface AuthUser {
  id: string;
  email: string;
  name: string;
}

export interface OAuthStatePayload {
  userId: string;
  workspaceId: string;
  provider: "google" | "meta";
  platform: "youtube" | "gdrive" | "instagram" | "facebook";
  nonce: string;
  exp: number;
}

export type OwnedWorkspaceResult =
  | { ok: true; workspace: WorkspaceRow }
  | { ok: false; status: 403 | 404; error: string };

export function parseCookies(cookieHeader: string | null): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!cookieHeader) return cookies;

  for (const part of cookieHeader.split(";")) {
    const eqIndex = part.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = part.slice(0, eqIndex).trim();
    const rawValue = part.slice(eqIndex + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(rawValue);
    } catch {
      cookies[key] = rawValue;
    }
  }
  return cookies;
}

export function buildCookieHeader(
  name: string,
  value: string,
  opts: {
    maxAge: number;
    appUrl: string;
    path?: string;
    httpOnly?: boolean;
    sameSite?: "Lax" | "Strict" | "None";
  }
): string {
  const attrs = [
    `${name}=${value}`,
    `Path=${opts.path ?? "/"}`,
    `Max-Age=${Math.max(0, Math.floor(opts.maxAge))}`,
    `SameSite=${opts.sameSite ?? "Lax"}`,
  ];
  if (opts.httpOnly !== false) {
    attrs.push("HttpOnly");
  }
  if (opts.appUrl.trim().toLowerCase().startsWith("https://")) {
    attrs.push("Secure");
  }
  return attrs.join("; ");
}

export function createSessionCookie(userId: string, ctx: AppContext): string {
  const exp = Date.now() + SESSION_MAX_AGE_SECONDS * 1000;
  const token = signSessionToken({ userId, exp }, ctx.sessionSecret);
  return buildCookieHeader(SESSION_COOKIE_NAME, token, {
    maxAge: SESSION_MAX_AGE_SECONDS,
    appUrl: ctx.appUrl,
  });
}

export function clearSessionCookie(appUrl: string): string {
  return buildCookieHeader(SESSION_COOKIE_NAME, "", {
    maxAge: 0,
    appUrl,
  });
}

export function createOAuthStateCookie(stateToken: string, appUrl: string): string {
  return buildCookieHeader(OAUTH_STATE_COOKIE_NAME, stateToken, {
    maxAge: OAUTH_STATE_MAX_AGE_SECONDS,
    appUrl,
  });
}

export function clearOAuthStateCookie(appUrl: string): string {
  return buildCookieHeader(OAUTH_STATE_COOKIE_NAME, "", {
    maxAge: 0,
    appUrl,
  });
}

export function signOAuthState(
  input: Omit<OAuthStatePayload, "nonce" | "exp">,
  secret: string
): string {
  const payload: OAuthStatePayload = {
    ...input,
    nonce: randomBytes(16).toString("base64url"),
    exp: Date.now() + OAUTH_STATE_MAX_AGE_SECONDS * 1000,
  };
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function verifyOAuthState(token: string, secret: string): OAuthStatePayload | null {
  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expectedSig = createHmac("sha256", secret).update(body).digest("base64url");
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as OAuthStatePayload;
    if (
      !parsed.userId ||
      !parsed.workspaceId ||
      !parsed.provider ||
      !parsed.platform ||
      !parsed.nonce ||
      typeof parsed.exp !== "number" ||
      Date.now() > parsed.exp
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function verifySessionUserId(request: Request, sessionSecret: string): string | null {
  const cookies = parseCookies(request.headers.get("cookie"));
  const token = cookies[SESSION_COOKIE_NAME];
  if (!token) return null;
  const payload = verifySessionToken(token, sessionSecret);
  if (!payload?.userId || !isUuid(payload.userId)) return null;
  return payload.userId;
}

export function getSessionUserId(request: Request, ctx: AppContext): string | null {
  return verifySessionUserId(request, ctx.sessionSecret);
}

export async function requireAuthUser(
  request: Request,
  ctx: AppContext
): Promise<AuthUser | null> {
  const userId = getSessionUserId(request, ctx);
  if (!userId) {
    return null;
  }

  const [row] = await ctx.db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  return row ?? null;
}

/**
 * Verifies the HMAC session cookie BEFORE acquiring a Postgres connection so
 * unauthenticated probes never open a TCP socket.
 */
export async function withAuthContext(
  request: Request,
  fn: (ctx: AppContext, user: AuthUser) => Promise<Response>
): Promise<Response> {
  const userId = verifySessionUserId(request, getSessionSecret());
  if (!userId) {
    return unauthorizedResponse();
  }

  return withAppContext(async (ctx) => {
    const [row] = await ctx.db
      .select({
        id: users.id,
        email: users.email,
        name: users.name,
      })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    if (!row) {
      return unauthorizedResponse();
    }

    return fn(ctx, row);
  });
}

export function unauthorizedResponse(): Response {
  return Response.json({ error: "Unauthorized" }, { status: 401 });
}

export async function requireOwnedWorkspace(
  db: AutoUpDb,
  userId: string,
  workspaceId: string
): Promise<OwnedWorkspaceResult> {
  if (!isUuid(workspaceId)) {
    return { ok: false, status: 404, error: "Workspace not found" };
  }

  const [workspace] = await db
    .select()
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);

  if (!workspace) {
    return { ok: false, status: 404, error: "Workspace not found" };
  }

  if (workspace.ownerId !== userId) {
    return { ok: false, status: 403, error: "Forbidden" };
  }

  return { ok: true, workspace };
}

export function slugifyWorkspaceName(name: string): string {
  const base = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  const suffix = randomBytes(4).toString("hex");
  return `${base || "channel"}-${suffix}`;
}
