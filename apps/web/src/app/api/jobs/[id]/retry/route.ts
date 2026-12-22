import { and, eq, inArray, ne } from "drizzle-orm";
import { platformConnections, publishJobs } from "@autoup/core/db";
import {
  requireAuthUser,
  requireOwnedWorkspace,
  unauthorizedResponse,
} from "@/lib/auth";
import { withAppContext } from "@/lib/context";
import { isUuid, readJsonBody } from "@/lib/validation";

const RETRYABLE_STATUSES = ["FAILED", "RETRY", "NEEDS_ACTION"] as const;

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
): Promise<Response> {
  return withAppContext(async (ctx) => {
    const user = await requireAuthUser(request, ctx);
    if (!user) {
      return unauthorizedResponse();
    }

    const { id } = await context.params;
    if (!isUuid(id)) {
      return Response.json({ error: "Job not found" }, { status: 404 });
    }

    const [job] = await ctx.db
      .select()
      .from(publishJobs)
      .where(eq(publishJobs.id, id))
      .limit(1);

    if (!job) {
      return Response.json({ error: "Job not found" }, { status: 404 });
    }

    const owned = await requireOwnedWorkspace(ctx.db, user.id, job.workspaceId);
    if (!owned.ok) {
      return Response.json({ error: owned.error }, { status: owned.status });
    }

    if (job.status === "PUBLISHED" || job.status === "RUNNING") {
      return Response.json(
        { error: `Job in status ${job.status} cannot be retried` },
        { status: 409 }
      );
    }

    const body = await readJsonBody(request);
    if (body?.reconnect === true) {
      await ctx.db
        .update(platformConnections)
        .set({
          status: "CONNECTED",
          lastError: null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(platformConnections.id, job.connectionId),
            eq(platformConnections.workspaceId, job.workspaceId),
            eq(platformConnections.status, "NEEDS_ACTION"),
            ne(platformConnections.credentialsEncrypted, "")
          )
        );
    }

    const [updated] = await ctx.db
      .update(publishJobs)
      .set({
        status: "QUEUED",
        attempts: 0,
        nextRunAt: new Date(),
        lockedBy: null,
        lockedAt: null,
        lastErrorCode: null,
        lastErrorMessage: null,
      })
      .where(
        and(
          eq(publishJobs.id, job.id),
          inArray(publishJobs.status, [...RETRYABLE_STATUSES])
        )
      )
      .returning();

    if (!updated) {
      return Response.json(
        { error: "Job is no longer in a retryable state" },
        { status: 409 }
      );
    }

    return Response.json({ job: updated });
  });
}
