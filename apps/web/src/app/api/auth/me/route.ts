import { asc, eq } from "drizzle-orm";
import { workspaces } from "@autoup/core/db";
import { requireAuthUser, unauthorizedResponse } from "@/lib/auth";
import { withAppContext } from "@/lib/context";
import { maskWorkspace } from "@/lib/validation";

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
      user,
      workspaces: rows.map(maskWorkspace),
      sponsorUrl: ctx.sponsorUrl,
    });
  });
}
