import { and, asc, eq, inArray } from "drizzle-orm";
import { publishJobs } from "@autoup/core/db";
import {
  requireAuthUser,
  requireOwnedWorkspace,
  unauthorizedResponse,
} from "@/lib/auth";
import { withAppContext } from "@/lib/context";
import { asNonEmptyString, isUuid, readJsonBody } from "@/lib/validation";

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
    if (!workspaceId) {
      return Response.json({ error: "workspaceId is required" }, { status: 400 });
    }

    const owned = await requireOwnedWorkspace(ctx.db, user.id, workspaceId);
    if (!owned.ok) {
      return Response.json({ error: owned.error }, { status: owned.status });
    }

    const jobId = asNonEmptyString(body.jobId);
    let targetId: string | undefined;

    if (jobId) {
      if (!isUuid(jobId)) {
        return Response.json({ error: "Job not found" }, { status: 404 });
      }
      const [existing] = await ctx.db
        .select()
        .from(publishJobs)
        .where(and(eq(publishJobs.id, jobId), eq(publishJobs.workspaceId, workspaceId)))
        .limit(1);

      if (!existing) {
        return Response.json({ error: "Job not found" }, { status: 404 });
      }
      if (existing.status !== "QUEUED" && existing.status !== "RETRY") {
        return Response.json(
          { error: `Job in status ${existing.status} cannot be run now` },
          { status: 409 }
        );
      }
      targetId = existing.id;
    } else {
      const [earliest] = await ctx.db
        .select({ id: publishJobs.id })
        .from(publishJobs)
        .where(
          and(
            eq(publishJobs.workspaceId, workspaceId),
            inArray(publishJobs.status, ["QUEUED", "RETRY"])
          )
        )
        .orderBy(asc(publishJobs.nextRunAt))
        .limit(1);

      if (!earliest) {
        return Response.json({ error: "No pending jobs found" }, { status: 404 });
      }
      targetId = earliest.id;
    }

    const [updated] = await ctx.db
      .update(publishJobs)
      .set({ nextRunAt: new Date() })
      .where(eq(publishJobs.id, targetId))
      .returning();

    return Response.json({ job: updated });
  });
}
