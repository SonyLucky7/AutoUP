import { asc, eq } from "drizzle-orm";
import { workspaces } from "@autoup/core/db";
import { withAuthContext } from "@/lib/auth";
import { maskWorkspace } from "@/lib/validation";

export async function GET(request: Request): Promise<Response> {
  return withAuthContext(request, async (ctx, user) => {

    const rows = await ctx.db
      .select()
      .from(workspaces)
      .where(eq(workspaces.ownerId, user.id))
      .orderBy(asc(workspaces.createdAt));

    return Response.json({
      user,
      workspaces: rows.map(maskWorkspace),
      sponsorUrl: ctx.sponsorUrl,
    });
  });
}
