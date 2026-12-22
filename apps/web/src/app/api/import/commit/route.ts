import { and, eq } from "drizzle-orm";
import {
  enqueueBulkJobs,
  mediaAssets,
  platformConnections,
  publishJobs,
  scheduleRules,
  type EnqueueBulkItem,
  type PublishJobRow,
  type PublishPlatform,
} from "@autoup/core/db";
import { computeSequentialSlots } from "@autoup/core/scheduler";
import { generatePlatformSeo, validateHashtags } from "@autoup/core/seo";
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
  isRecord,
  readJsonBody,
} from "@/lib/validation";

interface CommitOverride {
  caption?: string;
  title?: string;
  tags?: string[] | string;
}

interface CommitItemInput {
  sourceKey: string;
  filename: string;
  bytesSize: number;
  mimeType: string;
  title?: string | null;
  description?: string | null;
  featuredSubjects?: string | null;
  category?: string | null;
  slotKey?: string;
  scheduledAt?: Date;
  overrides?: Partial<Record<PublishPlatform, CommitOverride>>;
}

function parseOverride(raw: unknown): CommitOverride | undefined {
  if (!isRecord(raw)) return undefined;
  const override: CommitOverride = {};
  if (typeof raw.caption === "string") override.caption = raw.caption;
  if (typeof raw.title === "string") override.title = raw.title;
  if (Array.isArray(raw.tags)) {
    override.tags = raw.tags.filter((t): t is string => typeof t === "string");
  } else if (typeof raw.tags === "string") {
    override.tags = raw.tags;
  }
  return override;
}

function normalizeTagsCsv(tags: string[] | string | undefined, fallback: string[]): string {
  if (Array.isArray(tags)) return tags.map((t) => t.trim()).filter(Boolean).join(",");
  if (typeof tags === "string") return tags.trim();
  return fallback.join(",");
}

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
  if (!workspaceId) {
    return Response.json({ error: "workspaceId is required" }, { status: 400 });
  }

  if (!Array.isArray(body.platforms) || body.platforms.length === 0) {
    return Response.json({ error: "platforms must be a non-empty array" }, { status: 400 });
  }
  const platforms: PublishPlatform[] = [];
  for (const rawPlatform of body.platforms) {
    if (!isPublishPlatform(rawPlatform)) {
      return Response.json({ error: `Invalid platform: ${String(rawPlatform)}` }, { status: 400 });
    }
    if (!platforms.includes(rawPlatform)) {
      platforms.push(rawPlatform);
    }
  }

  if (!Array.isArray(body.items) || body.items.length === 0) {
    return Response.json({ error: "items must be a non-empty array" }, { status: 400 });
  }

  const items: CommitItemInput[] = [];
  for (const rawItem of body.items) {
    if (!isRecord(rawItem)) {
      return Response.json({ error: "Each item must be an object" }, { status: 400 });
    }
    const sourceKey = asNonEmptyString(rawItem.sourceKey);
    const filename = asNonEmptyString(rawItem.filename);
    if (!sourceKey || !filename) {
      return Response.json(
        { error: "Each item requires sourceKey and filename" },
        { status: 400 }
      );
    }
    const bytesSize =
      typeof rawItem.bytesSize === "number" && Number.isFinite(rawItem.bytesSize) && rawItem.bytesSize >= 0
        ? Math.floor(rawItem.bytesSize)
        : 0;
    const mimeType = asNonEmptyString(rawItem.mimeType) ?? "video/mp4";

    const slotKey = asNonEmptyString(rawItem.slotKey);
    let scheduledAt: Date | undefined;
    if (rawItem.scheduledAt !== undefined) {
      const parsedDate = new Date(String(rawItem.scheduledAt));
      if (!Number.isFinite(parsedDate.getTime())) {
        return Response.json(
          { error: `Invalid scheduledAt for item ${filename}` },
          { status: 400 }
        );
      }
      scheduledAt = parsedDate;
    }
    if ((slotKey && !scheduledAt) || (!slotKey && scheduledAt)) {
      return Response.json(
        { error: `Item ${filename} must supply both slotKey and scheduledAt together` },
        { status: 400 }
      );
    }

    const overrides: Partial<Record<PublishPlatform, CommitOverride>> = {};
    if (isRecord(rawItem.overrides)) {
      for (const platform of platforms) {
        const parsed = parseOverride(rawItem.overrides[platform]);
        if (parsed) overrides[platform] = parsed;
      }
    }

    items.push({
      sourceKey,
      filename,
      bytesSize,
      mimeType,
      title: asNonEmptyString(rawItem.title) ?? null,
      description: asNonEmptyString(rawItem.description) ?? null,
      featuredSubjects: asNonEmptyString(rawItem.featuredSubjects) ?? null,
      category: asNonEmptyString(rawItem.category) ?? null,
      slotKey,
      scheduledAt,
      overrides,
    });
  }

  const ctx = getAppContext();
  const owned = await requireOwnedWorkspace(ctx.db, user.id, workspaceId);
  if (!owned.ok) {
    return Response.json({ error: owned.error }, { status: owned.status });
  }

  const [activeRule] = await ctx.db
    .select()
    .from(scheduleRules)
    .where(and(eq(scheduleRules.workspaceId, workspaceId), eq(scheduleRules.active, true)))
    .limit(1);
  const rule = activeRule ?? DEFAULT_SCHEDULE_RULES;

  // Validate Instagram caption overrides up front before writing any DB rows.
  for (const item of items) {
    const igOverrideCaption = item.overrides?.instagram?.caption;
    if (igOverrideCaption !== undefined) {
      try {
        validateHashtags(igOverrideCaption, {
          maxHashtags: rule.maxHashtags,
          lowercaseOnly: rule.lowercaseTagsOnly,
          exactCount: true,
        });
      } catch (err) {
        return Response.json(
          {
            error: `Invalid Instagram caption for ${item.filename}: ${err instanceof Error ? err.message : "hashtag validation failed"}`,
          },
          { status: 400 }
        );
      }
    }
  }

  const connections = await ctx.db
    .select()
    .from(platformConnections)
    .where(eq(platformConnections.workspaceId, workspaceId));

  const connectionByPlatform = new Map<PublishPlatform, string>();
  for (const conn of connections) {
    if (
      isPublishPlatform(conn.platform) &&
      conn.status === "CONNECTED" &&
      !connectionByPlatform.has(conn.platform)
    ) {
      connectionByPlatform.set(conn.platform, conn.id);
    }
  }

  for (const platform of platforms) {
    if (!connectionByPlatform.has(platform)) {
      return Response.json(
        { error: `No connected ${platform} account configured for this workspace` },
        { status: 400 }
      );
    }
  }

  const insertedAssets = await ctx.db
    .insert(mediaAssets)
    .values(
      items.map((item, index) => ({
        workspaceId,
        sourceType: "gdrive" as const,
        sourceKey: item.sourceKey,
        filename: item.filename,
        sortOrder: index,
        bytesSize: item.bytesSize,
        mimeType: item.mimeType,
        title: item.title,
        description: item.description,
        featuredSubjects: item.featuredSubjects,
        category: item.category,
        status: "READY" as const,
      }))
    )
    .returning();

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

  let jobsCreated = 0;
  let skippedDuplicates = 0;
  const allJobs: PublishJobRow[] = [];

  for (const platform of platforms) {
    const autoCount = items.filter((item) => !item.slotKey).length;
    const autoSlots =
      autoCount > 0
        ? computeSequentialSlots({
            count: autoCount,
            dailyTimes: rule.slotsJson,
            timeZone: owned.workspace.timezone,
            occupiedSlotKeys: occupiedByPlatform.get(platform),
          })
        : [];
    let autoCursor = 0;

    const bulkItems: EnqueueBulkItem[] = [];
    for (let index = 0; index < items.length; index++) {
      const item = items[index];
      const asset = insertedAssets[index];
      const slot =
        item.slotKey && item.scheduledAt
          ? { slotKey: item.slotKey, scheduledAt: item.scheduledAt }
          : autoSlots[autoCursor++];

      const seo = await generatePlatformSeo({
        platform,
        filename: item.filename,
        title: item.title,
        description: item.description,
        featuredSubjects: item.featuredSubjects,
        category: item.category,
        orderIndex: index,
        rule: {
          maxHashtags: rule.maxHashtags,
          lowercaseTagsOnly: rule.lowercaseTagsOnly,
          igKeywordTemplate:
            "igKeywordTemplate" in rule ? rule.igKeywordTemplate : null,
        },
      });

      const override = item.overrides?.[platform];
      bulkItems.push({
        assetId: asset.id,
        slotKey: slot.slotKey,
        scheduledAt: slot.scheduledAt,
        resolvedCaption: override?.caption ?? seo.caption,
        resolvedTitle: override?.title ?? seo.title,
        resolvedTags: normalizeTagsCsv(override?.tags, seo.tags),
      });
    }

    const result = await enqueueBulkJobs(ctx.db, {
      workspaceId,
      platform,
      connectionId: connectionByPlatform.get(platform)!,
      items: bulkItems,
    });
    jobsCreated += result.created;
    skippedDuplicates += result.skippedDuplicates;
    allJobs.push(...result.jobs);
  }

  return Response.json(
    {
      assetsCreated: insertedAssets.length,
      jobsCreated,
      skippedDuplicates,
      assets: insertedAssets,
      jobs: allJobs,
    },
    { status: 201 }
  );
}
