import { asc, eq } from "drizzle-orm";
import { scheduleRules, workspaces } from "@autoup/core/db";
import {
  requireAuthUser,
  slugifyWorkspaceName,
  unauthorizedResponse,
} from "@/lib/auth";
import { withAppContext } from "@/lib/context";
import {
  asNonEmptyString,
  DEFAULT_SCHEDULE_RULES,
  isValidTimeZone,
  maskWorkspace,
  readJsonBody,
} from "@/lib/validation";

function parseWebhookUrl(
  value: unknown
): { ok: true; url: string | null } | { ok: false; error: string } {
  if (value === undefined || value === null || value === "") {
    return { ok: true, url: null };
  }
  if (typeof value !== "string") {
    return { ok: false, error: "webhookUrl must be a string" };
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return { ok: true, url: null };
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return { ok: false, error: "webhookUrl must use http:// or https://" };
    }
    return { ok: true, url: parsed.toString() };
  } catch {
    return { ok: false, error: "webhookUrl must be a valid URL" };
  }
}

export async function GET(request: Request): Promise<Response> {
  return withAppContext(async (ctx) => {
    const user = await requireAuthUser(request, ctx);
    if (!user) {
      return unauthorizedResponse();
    }

    const rows = await ctx.db
      .select()
      .from(workspaces)
      .where(eq(workspaces.ownerId, user.id))
      .orderBy(asc(workspaces.createdAt));

    return Response.json({
      workspaces: rows.map(maskWorkspace),
    });
  });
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

    const name = asNonEmptyString(body.name);
    if (!name) {
      return Response.json({ error: "Workspace name is required" }, { status: 400 });
    }

    const timezone = asNonEmptyString(body.timezone) ?? "Asia/Kolkata";
    if (!isValidTimeZone(timezone)) {
      return Response.json({ error: `Invalid timezone: ${timezone}` }, { status: 400 });
    }

    const dryRun = typeof body.dryRun === "boolean" ? body.dryRun : true;
    const webhookResult = parseWebhookUrl(body.webhookUrl);
    if (!webhookResult.ok) {
      return Response.json({ error: webhookResult.error }, { status: 400 });
    }

    const webhookUrlEncrypted = webhookResult.url
      ? ctx.vault.encryptJson({ url: webhookResult.url })
      : null;

    const [workspace] = await ctx.db
      .insert(workspaces)
      .values({
        ownerId: user.id,
        name,
        slug: slugifyWorkspaceName(name),
        timezone,
        dryRun,
        webhookUrlEncrypted,
      })
      .returning();

    await ctx.db.insert(scheduleRules).values({
      workspaceId: workspace.id,
      ...DEFAULT_SCHEDULE_RULES,
    });

    return Response.json({ workspace: maskWorkspace(workspace) }, { status: 201 });
  });
}
