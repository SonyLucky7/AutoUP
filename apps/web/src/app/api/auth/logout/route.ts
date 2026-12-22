import { clearSessionCookie } from "@/lib/auth";
import { getAppContext } from "@/lib/context";

export async function POST(): Promise<Response> {
  const ctx = getAppContext();
  return Response.json(
    { ok: true },
    {
      status: 200,
      headers: {
        "set-cookie": clearSessionCookie(ctx.appUrl),
      },
    }
  );
}
