import { eq } from "drizzle-orm";
import { workspaces } from "@autoup/core/db";
import {
  requireAuthUser,
  requireOwnedWorkspace,
  unauthorizedResponse,
} from "@/lib/auth";
import { withAppContext } from "@/lib/context";
import {
  asNonEmptyString,
  isValidTimeZone,
  maskWorkspace,
  readJsonBody,
} from "@/lib/validation";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
): Promise<Response> {
  return withAppContext(async (ctx) => {
    const user = await requireAuthUser(request, ctx);
    if (!user) {
      return unauthorizedResponse();
    }

    const { id } = await context.params;
    const owned = await requireOwnedWorkspace(ctx.db, user.id, id);
    if (!owned.ok) {
      return Response.json({ error: owned.error }, { status: owned.status });
    }

    const body = await readJsonBody(request);
    if (!body) {
      return Response.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const updates: Partial<typeof workspaces.$inferInsert> = {};

    if (body.name !== undefined) {
      const name = asNonEmptyString(body.name);
      if (!name) {
        return Response.json({ error: "Workspace name cannot be empty" }, { status: 400 });
      }
      updates.name = name;
    }

    if (body.timezone !== undefined) {
      const timezone = asNonEmptyString(body.timezone);
      if (!timezone || !isValidTimeZone(timezone)) {
        return Response.json({ error: "Invalid timezone" }, { status: 400 });
      }
      updates.timezone = timezone;
    }

    if (body.dryRun !== undefined) {
      if (typeof body.dryRun !== "boolean") {
        return Response.json({ error: "dryRun must be a boolean" }, { status: 400 });
      }
      updates.dryRun = body.dryRun;
    }

    if ("webhookUrl" in body) {
      if (body.webhookUrl === null || body.webhookUrl === "") {
        updates.webhookUrlEncrypted = null;
      } else if (typeof body.webhookUrl === "string") {
        const trimmed = body.webhookUrl.trim();
        if (!trimmed) {
          updates.webhookUrlEncrypted = null;
        } else {
          let parsedUrl: URL;
          try {
            parsedUrl = new URL(trimmed);
          } catch {
            return Response.json({ error: "webhookUrl must be a valid URL" }, { status: 400 });
          }
          if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") {
            return Response.json({ error: "webhookUrl must use http:// or https://" }, { status: 400 });
          }
          updates.webhookUrlEncrypted = ctx.vault.encryptJson({ url: parsedUrl.toString() });
        }
      } else {
        return Response.json({ error: "webhookUrl must be a string or null" }, { status: 400 });
      }
    }

    if (Object.keys(updates).length === 0) {
      return Response.json({ workspace: maskWorkspace(owned.workspace) });
    }

    const [updated] = await ctx.db
      .update(workspaces)
      .set(updates)
      .where(eq(workspaces.id, owned.workspace.id))
      .returning();

    return Response.json({ workspace: maskWorkspace(updated) });
  });
}
