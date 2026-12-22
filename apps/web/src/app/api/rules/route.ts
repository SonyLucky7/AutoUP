import { and, desc, eq } from "drizzle-orm";
import { scheduleRules, type AutoUpDb, type PublishPlatform } from "@autoup/core/db";
import {
  requireAuthUser,
  requireOwnedWorkspace,
  unauthorizedResponse,
} from "@/lib/auth";
import { withAppContext } from "@/lib/context";
import {
  asNonEmptyString,
  DEFAULT_SCHEDULE_RULES,
  isPublishPlatform,
  isValidTimeSlot,
  readJsonBody,
} from "@/lib/validation";

async function findWorkspaceRule(db: AutoUpDb, workspaceId: string) {
  const [activeRule] = await db
    .select()
    .from(scheduleRules)
    .where(and(eq(scheduleRules.workspaceId, workspaceId), eq(scheduleRules.active, true)))
    .limit(1);
  if (activeRule) return activeRule;

  const [anyRule] = await db
    .select()
    .from(scheduleRules)
    .where(eq(scheduleRules.workspaceId, workspaceId))
    .orderBy(desc(scheduleRules.active))
    .limit(1);
  return anyRule ?? null;
}

export async function GET(request: Request): Promise<Response> {
  return withAppContext(async (ctx) => {
    const user = await requireAuthUser(request, ctx);
    if (!user) {
      return unauthorizedResponse();
    }

    const url = new URL(request.url);
    const workspaceId = asNonEmptyString(url.searchParams.get("workspaceId"));
    if (!workspaceId) {
      return Response.json({ error: "workspaceId query parameter is required" }, { status: 400 });
    }

    const owned = await requireOwnedWorkspace(ctx.db, user.id, workspaceId);
    if (!owned.ok) {
      return Response.json({ error: owned.error }, { status: owned.status });
    }

    const existing = await findWorkspaceRule(ctx.db, workspaceId);
    if (!existing) {
      const [created] = await ctx.db
        .insert(scheduleRules)
        .values({ workspaceId, ...DEFAULT_SCHEDULE_RULES })
        .returning();
      return Response.json({ rule: created });
    }

    return Response.json({ rule: existing });
  });
}

export async function PUT(request: Request): Promise<Response> {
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
    if (!workspaceId) {
      return Response.json({ error: "workspaceId is required" }, { status: 400 });
    }

    const owned = await requireOwnedWorkspace(ctx.db, user.id, workspaceId);
    if (!owned.ok) {
      return Response.json({ error: owned.error }, { status: owned.status });
    }

    const updates: Partial<typeof scheduleRules.$inferInsert> = {};

    if (body.name !== undefined) {
      const name = asNonEmptyString(body.name);
      if (!name) {
        return Response.json({ error: "Rule name cannot be empty" }, { status: 400 });
      }
      updates.name = name;
    }

    if (body.slotsJson !== undefined) {
      if (!Array.isArray(body.slotsJson) || body.slotsJson.length === 0) {
        return Response.json(
          { error: "slotsJson must be a non-empty array of HH:mm strings" },
          { status: 400 }
        );
      }
      const slots: string[] = [];
      for (const slot of body.slotsJson) {
        if (typeof slot !== "string" || !isValidTimeSlot(slot)) {
          return Response.json(
            { error: `Invalid time slot "${String(slot)}"; expected HH:mm` },
            { status: 400 }
          );
        }
        if (!slots.includes(slot)) {
          slots.push(slot);
        }
      }
      updates.slotsJson = slots.sort();
    }

    if (body.platformsJson !== undefined) {
      if (!Array.isArray(body.platformsJson) || body.platformsJson.length === 0) {
        return Response.json(
          { error: "platformsJson must be a non-empty array of valid platforms" },
          { status: 400 }
        );
      }
      const platforms: PublishPlatform[] = [];
      for (const platform of body.platformsJson) {
        if (!isPublishPlatform(platform)) {
          return Response.json(
            { error: `Invalid platform "${String(platform)}"` },
            { status: 400 }
          );
        }
        if (!platforms.includes(platform)) {
          platforms.push(platform);
        }
      }
      updates.platformsJson = platforms;
    }

    if (body.maxHashtags !== undefined) {
      if (
        typeof body.maxHashtags !== "number" ||
        !Number.isInteger(body.maxHashtags) ||
        body.maxHashtags < 0
      ) {
        return Response.json({ error: "maxHashtags must be an integer >= 0" }, { status: 400 });
      }
      updates.maxHashtags = body.maxHashtags;
    }

    if (body.lowercaseTagsOnly !== undefined) {
      if (typeof body.lowercaseTagsOnly !== "boolean") {
        return Response.json({ error: "lowercaseTagsOnly must be a boolean" }, { status: 400 });
      }
      updates.lowercaseTagsOnly = body.lowercaseTagsOnly;
    }

    if ("igKeywordTemplate" in body) {
      if (body.igKeywordTemplate === null || body.igKeywordTemplate === "") {
        updates.igKeywordTemplate = null;
      } else if (typeof body.igKeywordTemplate === "string") {
        updates.igKeywordTemplate = body.igKeywordTemplate.trim();
      } else {
        return Response.json(
          { error: "igKeywordTemplate must be a string or null" },
          { status: 400 }
        );
      }
    }

    if ("ytDefaultPlaylistId" in body) {
      if (body.ytDefaultPlaylistId === null || body.ytDefaultPlaylistId === "") {
        updates.ytDefaultPlaylistId = null;
      } else if (typeof body.ytDefaultPlaylistId === "string") {
        updates.ytDefaultPlaylistId = body.ytDefaultPlaylistId.trim();
      } else {
        return Response.json(
          { error: "ytDefaultPlaylistId must be a string or null" },
          { status: 400 }
        );
      }
    }

    if (body.ytUseNativeSchedule !== undefined) {
      if (typeof body.ytUseNativeSchedule !== "boolean") {
        return Response.json({ error: "ytUseNativeSchedule must be a boolean" }, { status: 400 });
      }
      updates.ytUseNativeSchedule = body.ytUseNativeSchedule;
    }

    if (body.graceMinutes !== undefined) {
      if (
        typeof body.graceMinutes !== "number" ||
        !Number.isInteger(body.graceMinutes) ||
        body.graceMinutes <= 0
      ) {
        return Response.json({ error: "graceMinutes must be an integer > 0" }, { status: 400 });
      }
      updates.graceMinutes = body.graceMinutes;
    }

    if (body.active !== undefined) {
      if (typeof body.active !== "boolean") {
        return Response.json({ error: "active must be a boolean" }, { status: 400 });
      }
      updates.active = body.active;
    }

    if (Object.keys(updates).length === 0) {
      return Response.json(
        { error: "No rule fields provided to update" },
        { status: 400 }
      );
    }

    const existing = await findWorkspaceRule(ctx.db, workspaceId);
    if (!existing) {
      const [created] = await ctx.db
        .insert(scheduleRules)
        .values({
          workspaceId,
          ...DEFAULT_SCHEDULE_RULES,
          ...updates,
        })
        .returning();
      return Response.json({ rule: created }, { status: 201 });
    }

    const [updated] = await ctx.db
      .update(scheduleRules)
      .set(updates)
      .where(eq(scheduleRules.id, existing.id))
      .returning();

    return Response.json({ rule: updated });
  });
}
