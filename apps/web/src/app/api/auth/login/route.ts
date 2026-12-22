import { eq } from "drizzle-orm";
import { verifyPassword } from "@autoup/core/crypto";
import { users } from "@autoup/core/db";
import { createSessionCookie } from "@/lib/auth";
import { withAppContext } from "@/lib/context";
import { asNonEmptyString, readJsonBody } from "@/lib/validation";

export async function POST(request: Request): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body) {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const email = asNonEmptyString(body.email)?.toLowerCase();
  const password = typeof body.password === "string" ? body.password : "";
  if (!email || !password) {
    return Response.json({ error: "Email and password are required" }, { status: 400 });
  }

  return withAppContext(async (ctx) => {
    const [user] = await ctx.db
      .select({
        id: users.id,
        email: users.email,
        name: users.name,
        passwordHash: users.passwordHash,
      })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);

    if (!user || !user.passwordHash || !verifyPassword(password, user.passwordHash)) {
      return Response.json({ error: "Invalid email or password" }, { status: 401 });
    }

    return Response.json(
      {
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
        },
      },
      {
        status: 200,
        headers: {
          "set-cookie": createSessionCookie(user.id, ctx),
        },
      }
    );
  });
}
