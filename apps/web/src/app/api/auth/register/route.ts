import { eq } from "drizzle-orm";
import { hashPassword } from "@autoup/core/crypto";
import { scheduleRules, users, workspaces } from "@autoup/core/db";
import { createSessionCookie, slugifyWorkspaceName } from "@/lib/auth";
import { withAppContext } from "@/lib/context";
import {
  asNonEmptyString,
  DEFAULT_SCHEDULE_RULES,
  isUniqueConstraintError,
  isValidEmail,
  maskWorkspace,
  MAX_PASSWORD_LENGTH,
  readJsonBody,
} from "@/lib/validation";

export async function POST(request: Request): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body) {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const rawEmail = asNonEmptyString(body.email);
  const password = typeof body.password === "string" ? body.password : "";
  const email = rawEmail?.toLowerCase();

  if (!email || !isValidEmail(email)) {
    return Response.json({ error: "A valid email address is required" }, { status: 400 });
  }
  if (password.length < 8) {
    return Response.json({ error: "Password must be at least 8 characters" }, { status: 400 });
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return Response.json(
      { error: `Password must be at most ${MAX_PASSWORD_LENGTH} characters` },
      { status: 400 }
    );
  }

  const name = asNonEmptyString(body.name) ?? email.split("@")[0];

  return withAppContext(async (ctx) => {
    const [existing] = await ctx.db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);
    if (existing) {
      return Response.json({ error: "Email is already registered" }, { status: 409 });
    }

    const passwordHash = hashPassword(password);

    let createdUser: { id: string; email: string; name: string };
    try {
      const [inserted] = await ctx.db
        .insert(users)
        .values({ email, name, passwordHash })
        .returning({
          id: users.id,
          email: users.email,
          name: users.name,
        });
      createdUser = inserted;
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        return Response.json({ error: "Email is already registered" }, { status: 409 });
      }
      throw err;
    }

    const [workspace] = await ctx.db
      .insert(workspaces)
      .values({
        ownerId: createdUser.id,
        name: "My Channel",
        slug: slugifyWorkspaceName("My Channel"),
        timezone: "Asia/Kolkata",
        dryRun: true,
      })
      .returning();

    await ctx.db.insert(scheduleRules).values({
      workspaceId: workspace.id,
      ...DEFAULT_SCHEDULE_RULES,
    });

    const masked = maskWorkspace(workspace);
    return Response.json(
      {
        user: createdUser,
        workspace: masked,
        workspaces: [masked],
      },
      {
        status: 201,
        headers: {
          "set-cookie": createSessionCookie(createdUser.id, ctx),
        },
      }
    );
  });
}
