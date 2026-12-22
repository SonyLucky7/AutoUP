import { clearSessionCookie } from "@/lib/auth";
import { getPublicAppUrl } from "@/lib/context";

export async function POST(): Promise<Response> {
  return Response.json(
    { ok: true },
    {
      status: 200,
      headers: {
        "set-cookie": clearSessionCookie(getPublicAppUrl()),
      },
    }
  );
}
