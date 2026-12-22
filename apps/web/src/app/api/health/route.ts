export async function GET(): Promise<Response> {
  return Response.json({
    ok: true,
    app: "autoup.dev",
    version: "0.1.0",
  });
}
