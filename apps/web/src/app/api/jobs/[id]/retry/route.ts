import { eq } from "drizzle-orm";
import { platformConnections, publishJobs } from "@autoup/core/db";
import {
  requireAuthUser,
  requireOwnedWorkspace,
  unauthorizedResponse,
} from "@/lib/auth";
import { getAppContext } from "@/lib/context";
import { isUuid, readJsonBody } from "@/lib/validation";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
): Promise<Response> {
  const user = await requireAuthUser(request);
  if (!user) {
    return unauthorizedResponse();
  }

  const { id } = await context.params;
  if (!isUuid(id)) {
    return Response.json({ error: "Job not found" }, { status: 404 });
  }

  const ctx = getAppContext();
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

  const body = await readJsonBody(request);
  if (body?.reconnect === true) {
    await ctx.db
      .update(platformConnections)
      .set({
        status: "CONNECTED",
        lastError: null,
        updatedAt: new Date(),
      })
      .where(eq(platformConnections.id, job.connectionId));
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
    .where(eq(publishJobs.id, job.id))
    .returning();

  return Response.json({ job: updated });
}
