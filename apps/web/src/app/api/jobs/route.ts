import { desc, eq, inArray } from "drizzle-orm";
import {
  mediaAssets,
  publishJobs,
  publishLogs,
  type PublishLogRow,
} from "@autoup/core/db";
import {
  requireAuthUser,
  requireOwnedWorkspace,
  unauthorizedResponse,
} from "@/lib/auth";
import { withAppContext } from "@/lib/context";
import { asNonEmptyString } from "@/lib/validation";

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

    const rawLimit = Number(url.searchParams.get("limit") ?? "100");
    const limit =
      Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), 200) : 100;

    const owned = await requireOwnedWorkspace(ctx.db, user.id, workspaceId);
    if (!owned.ok) {
      return Response.json({ error: owned.error }, { status: owned.status });
    }

    const rows = await ctx.db
      .select({
        job: publishJobs,
        filename: mediaAssets.filename,
        sourceKey: mediaAssets.sourceKey,
        assetTitle: mediaAssets.title,
      })
      .from(publishJobs)
      .innerJoin(mediaAssets, eq(publishJobs.assetId, mediaAssets.id))
      .where(eq(publishJobs.workspaceId, workspaceId))
      .orderBy(desc(publishJobs.scheduledAt))
      .limit(limit);

    const jobIds = rows.map((r) => r.job.id);
    const logsByJob = new Map<string, PublishLogRow[]>();

    if (jobIds.length > 0) {
      const logs = await ctx.db
        .select()
        .from(publishLogs)
        .where(inArray(publishLogs.jobId, jobIds))
        .orderBy(desc(publishLogs.createdAt));

      for (const log of logs) {
        const bucket = logsByJob.get(log.jobId) ?? [];
        if (bucket.length < 10) {
          bucket.push(log);
          logsByJob.set(log.jobId, bucket);
        }
      }
    }

    return Response.json({
      jobs: rows.map((r) => ({
        ...r.job,
        filename: r.filename,
        sourceKey: r.sourceKey,
        assetTitle: r.assetTitle,
        logs: logsByJob.get(r.job.id) ?? [],
      })),
    });
  });
}
