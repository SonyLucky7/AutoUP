import { and, eq } from "drizzle-orm";
import {
  platformConnections,
  publishJobs,
  scheduleRules,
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
import { getAppContext } from "@/lib/context";
import {
  asNonEmptyString,
  DEFAULT_SCHEDULE_RULES,
  isPublishPlatform,
  readJsonBody,
} from "@/lib/validation";

const DRIVE_READONLY_SCOPE = "https://www.googleapis.com/auth/drive.readonly";

export async function POST(request: Request): Promise<Response> {
  const user = await requireAuthUser(request);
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

  const ctx = getAppContext();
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
    .limit(1);

  if (!driveConn || driveConn.status !== "CONNECTED" || !driveConn.credentialsEncrypted) {
    return Response.json(
      { error: "Connect Google Drive first (Service Account or OAuth)" },
      { status: 400 }
    );
  }

  let accessToken: string;
  try {
    const rawCreds = ctx.vault.decryptJson<Record<string, unknown>>(
      driveConn.credentialsEncrypted
    );
    if (driveConn.authMode === "service_account") {
      accessToken = await getServiceAccountAccessToken(
        rawCreds as unknown as ServiceAccountCredentials,
        DRIVE_READONLY_SCOPE,
        ctx.fetchImpl
      );
    } else {
      const tok = asNonEmptyString(rawCreds.accessToken);
      if (!tok) {
        return Response.json(
          { error: "Google Drive connection is missing access token" },
          { status: 400 }
        );
      }
      accessToken = tok;
    }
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
}
