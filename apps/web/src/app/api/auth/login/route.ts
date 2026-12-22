import { eq } from "drizzle-orm";
import { verifyPassword } from "@autoup/core/crypto";
import { users } from "@autoup/core/db";
import { createSessionCookie } from "@/lib/auth";
import { withAppContext } from "@/lib/context";
import { asNonEmptyString, MAX_PASSWORD_LENGTH, readJsonBody } from "@/lib/validation";

// Precomputed dummy scrypt digest used to equalize timing when an email is not found.
const DUMMY_PASSWORD_HASH =
  "scrypt:19812be7e48e53d7065832a036c18e2e:62c995e6c50c90d64c53c0e5f931678fae2840f2bd8aafa57c2ef9a6e73645d640c8fad87762cdb06bb596f2928758561c77cd254ecce2adb8dfd7dd5f291363";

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
  if (password.length > MAX_PASSWORD_LENGTH) {
    return Response.json({ error: "Invalid email or password" }, { status: 401 });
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

    const passwordValid = verifyPassword(password, user?.passwordHash ?? DUMMY_PASSWORD_HASH);
    if (!user || !user.passwordHash || !passwordValid) {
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
