import { and, desc, eq } from "drizzle-orm";
import {
  platformConnections,
  publishJobs,
  scheduleRules,
  type ConnectionRow,
  type PublishPlatform,
} from "@autoup/core/db";
import {
  extractDriveFolderId,
  getServiceAccountAccessToken,
  listDriveFolderVideos,
  type ServiceAccountCredentials,
} from "@autoup/core/media";
import { computeSequentialSlots } from "@autoup/core/scheduler";
import { generatePlatformSeo, type GeneratedSeo } from "@autoup/core/seo";
import {
  requireAuthUser,
  requireOwnedWorkspace,
  unauthorizedResponse,
} from "@/lib/auth";
import { withAppContext, type AppContext } from "@/lib/context";
import { GOOGLE_TOKEN_URL, resolveOAuthAppCredentials } from "@/lib/oauth";
import {
  asNonEmptyString,
  DEFAULT_SCHEDULE_RULES,
  isPublishPlatform,
  isRecord,
  redactText,
  readJsonBody,
} from "@/lib/validation";

const DRIVE_READONLY_SCOPE = "https://www.googleapis.com/auth/drive.readonly";
const GOOGLE_REFRESH_WINDOW_MS = 5 * 60 * 1000;
const DEFAULT_GOOGLE_EXPIRES_IN = 3600;

function resolveExpiryDate(
  conn: ConnectionRow,
  rawCreds: Record<string, unknown>
): Date | null {
  if (conn.tokenExpiresAt instanceof Date && !Number.isNaN(conn.tokenExpiresAt.getTime())) {
    return conn.tokenExpiresAt;
  }
  const rawExpiry = asNonEmptyString(rawCreds.tokenExpiresAt);
  if (rawExpiry) {
    const parsed = new Date(rawExpiry);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed;
    }
  }
  return null;
}

async function resolveDriveAccessToken(
  ctx: AppContext,
  driveConn: ConnectionRow
): Promise<{ ok: true; accessToken: string } | { ok: false; status: 400 | 502; error: string }> {
  const rawCreds = ctx.vault.decryptJson<Record<string, unknown>>(driveConn.credentialsEncrypted);

  if (driveConn.authMode === "service_account") {
    const accessToken = await getServiceAccountAccessToken(
      rawCreds as unknown as ServiceAccountCredentials,
      DRIVE_READONLY_SCOPE,
      ctx.fetchImpl
    );
    return { ok: true, accessToken };
  }

  const existingToken = asNonEmptyString(rawCreds.accessToken);
  const refreshToken = asNonEmptyString(rawCreds.refreshToken);
  const expiresAt = resolveExpiryDate(driveConn, rawCreds);
  const needsRefresh =
    driveConn.authMode === "oauth" &&
    Boolean(refreshToken) &&
    (!existingToken ||
      (expiresAt !== null && expiresAt.getTime() - Date.now() <= GOOGLE_REFRESH_WINDOW_MS));

  if (!needsRefresh) {
    if (!existingToken) {
      return {
        ok: false,
        status: 400,
        error: "Google Drive connection is missing access token",
      };
    }
    return { ok: true, accessToken: existingToken };
  }

  const { clientId, clientSecret } = resolveOAuthAppCredentials("google", ctx, driveConn);
  if (!clientId || !clientSecret) {
    return {
      ok: false,
      status: 400,
      error: "Google Drive OAuth token expired and Google OAuth client credentials are missing",
    };
  }

  const secretsToRedact = [existingToken, refreshToken, clientSecret];
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: refreshToken!,
    client_id: clientId,
    client_secret: clientSecret,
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
    return {
      ok: false,
      status: 502,
      error: `Google Drive token refresh failed: ${redactText(msg, secretsToRedact)}`,
    };
  }

  const rawText = await res.text().catch(() => "");
  if (!res.ok) {
    return {
      ok: false,
      status: 502,
      error: `Google Drive token refresh returned HTTP ${res.status}: ${redactText(rawText, secretsToRedact).slice(0, 200)}`,
    };
  }

  let parsed: Record<string, unknown> = {};
  try {
    const json: unknown = JSON.parse(rawText);
    if (isRecord(json)) parsed = json;
  } catch {
    return {
      ok: false,
      status: 502,
      error: "Google Drive token refresh returned invalid JSON",
    };
  }

  const freshToken = asNonEmptyString(parsed.access_token);
  if (!freshToken) {
    return {
      ok: false,
      status: 502,
      error: "Google Drive token refresh response did not include access_token",
    };
  }

  const expiresIn =
    typeof parsed.expires_in === "number" &&
    Number.isFinite(parsed.expires_in) &&
    parsed.expires_in > 0
      ? parsed.expires_in
      : DEFAULT_GOOGLE_EXPIRES_IN;
  const newExpiresAt = new Date(Date.now() + expiresIn * 1000);
  const rotatedRefreshToken = asNonEmptyString(parsed.refresh_token) ?? refreshToken!;

  const updatedRaw: Record<string, unknown> = {
    ...rawCreds,
    accessToken: freshToken,
    refreshToken: rotatedRefreshToken,
    tokenExpiresAt: newExpiresAt.toISOString(),
  };
  await ctx.db
    .update(platformConnections)
    .set({
      credentialsEncrypted: ctx.vault.encryptJson(updatedRaw),
      tokenExpiresAt: newExpiresAt,
      updatedAt: new Date(),
    })
    .where(eq(platformConnections.id, driveConn.id));

  return { ok: true, accessToken: freshToken };
}

export async function POST(request: Request): Promise<Response> {
  return withAppContext(async (ctx) => {
    const user = await requireAuthUser(request, ctx);
    if (!user) {
      return unauthorizedResponse();
    }

    const body = await readJsonBody(request);
    if (!body) {
      return Response.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const workspaceId = asNonEmptyString(body.workspaceId);
    const folderUrlOrId = asNonEmptyString(body.folderUrlOrId);
    if (!workspaceId || !folderUrlOrId) {
      return Response.json(
        { error: "workspaceId and folderUrlOrId are required" },
        { status: 400 }
      );
    }

    let folderId: string;
    try {
      folderId = extractDriveFolderId(folderUrlOrId);
    } catch (err) {
      return Response.json(
        { error: err instanceof Error ? err.message : "Invalid Google Drive folder URL or ID" },
        { status: 400 }
      );
    }

    const owned = await requireOwnedWorkspace(ctx.db, user.id, workspaceId);
    if (!owned.ok) {
      return Response.json({ error: owned.error }, { status: owned.status });
    }

    const [driveConn] = await ctx.db
      .select()
      .from(platformConnections)
      .where(
        and(
          eq(platformConnections.workspaceId, workspaceId),
          eq(platformConnections.platform, "gdrive")
        )
      )
      .orderBy(desc(platformConnections.updatedAt))
      .limit(1);

    if (!driveConn || driveConn.status !== "CONNECTED" || !driveConn.credentialsEncrypted) {
      return Response.json(
        { error: "Connect Google Drive first (Service Account or OAuth)" },
        { status: 400 }
      );
    }

    let accessToken: string;
    try {
      const tokenResult = await resolveDriveAccessToken(ctx, driveConn);
      if (!tokenResult.ok) {
        return Response.json({ error: tokenResult.error }, { status: tokenResult.status });
      }
      accessToken = tokenResult.accessToken;
    } catch (err) {
      return Response.json(
        { error: err instanceof Error ? err.message : "Failed to authenticate with Google Drive" },
        { status: 502 }
      );
    }

    let files;
    try {
      files = await listDriveFolderVideos(folderId, accessToken, ctx.fetchImpl);
    } catch (err) {
      return Response.json(
        { error: err instanceof Error ? err.message : "Failed to list Google Drive folder" },
        { status: 502 }
      );
    }

    const [activeRule] = await ctx.db
      .select()
      .from(scheduleRules)
      .where(and(eq(scheduleRules.workspaceId, workspaceId), eq(scheduleRules.active, true)))
      .limit(1);

    const rule = activeRule ?? DEFAULT_SCHEDULE_RULES;
    let platforms: PublishPlatform[];
    if (Array.isArray(body.platforms) && body.platforms.length > 0) {
      const invalid = body.platforms.find((p) => !isPublishPlatform(p));
      if (invalid !== undefined) {
        return Response.json({ error: `Invalid platform: ${String(invalid)}` }, { status: 400 });
      }
      platforms = Array.from(new Set(body.platforms as PublishPlatform[]));
    } else {
      platforms = rule.platformsJson;
    }

    const existingJobs = await ctx.db
      .select({ platform: publishJobs.platform, slotKey: publishJobs.slotKey })
      .from(publishJobs)
      .where(eq(publishJobs.workspaceId, workspaceId));

    const occupiedByPlatform = new Map<PublishPlatform, Set<string>>();
    for (const platform of platforms) {
      occupiedByPlatform.set(platform, new Set<string>());
    }
    for (const row of existingJobs) {
      occupiedByPlatform.get(row.platform)?.add(row.slotKey);
    }

    const slotsByPlatform = new Map<
      PublishPlatform,
      Array<{ slotKey: string; scheduledAt: Date }>
    >();
    for (const platform of platforms) {
      slotsByPlatform.set(
        platform,
        computeSequentialSlots({
          count: files.length,
          dailyTimes: rule.slotsJson,
          timeZone: owned.workspace.timezone,
          occupiedSlotKeys: occupiedByPlatform.get(platform),
        })
      );
    }

    const category = asNonEmptyString(body.category) ?? null;

    const previewFiles = await Promise.all(
      files.map(async (file, index) => {
        const slots: Record<string, { slotKey: string; scheduledAt: string }> = {};
        const seo: Record<string, GeneratedSeo> = {};

        for (const platform of platforms) {
          const slot = slotsByPlatform.get(platform)![index];
          slots[platform] = {
            slotKey: slot.slotKey,
            scheduledAt: slot.scheduledAt.toISOString(),
          };
          seo[platform] = await generatePlatformSeo({
            platform,
            filename: file.filename,
            category,
            orderIndex: index,
            rule: {
              maxHashtags: rule.maxHashtags,
              lowercaseTagsOnly: rule.lowercaseTagsOnly,
              igKeywordTemplate:
                "igKeywordTemplate" in rule ? rule.igKeywordTemplate : null,
            },
          });
        }

        return {
          ...file,
          orderIndex: index,
          slots,
          seo,
        };
      })
    );

    return Response.json({
      folderId,
      timezone: owned.workspace.timezone,
      platforms,
      files: previewFiles,
    });
  });
}
