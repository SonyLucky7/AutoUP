import {
  createOAuthStateCookie,
  requireOwnedWorkspace,
  signOAuthState,
  withAuthContext,
} from "@/lib/auth";
import {
  buildOAuthRedirectUri,
  findConnectionForPlatform,
  GOOGLE_AUTHORIZE_URL,
  GOOGLE_SCOPES,
  isOAuthProvider,
  META_SCOPES,
  resolveOAuthAppCredentials,
  resolveOAuthPlatform,
} from "@/lib/oauth";
import { asNonEmptyString } from "@/lib/validation";

export async function GET(
  request: Request,
  context: { params: Promise<{ provider: string }> }
): Promise<Response> {
  return withAuthContext(request, async (ctx, user) => {

    const { provider } = await context.params;
    if (!isOAuthProvider(provider)) {
      return Response.json({ error: "Unsupported OAuth provider" }, { status: 404 });
    }

    const url = new URL(request.url);
    const workspaceId = asNonEmptyString(url.searchParams.get("workspaceId"));
    if (!workspaceId) {
      return Response.json({ error: "workspaceId query parameter is required" }, { status: 400 });
    }

    const platform = resolveOAuthPlatform(provider, url.searchParams.get("platform"));
    if (!platform) {
      return Response.json(
        { error: `Invalid platform for ${provider} OAuth` },
        { status: 400 }
      );
    }

    const owned = await requireOwnedWorkspace(ctx.db, user.id, workspaceId);
    if (!owned.ok) {
      return Response.json({ error: owned.error }, { status: owned.status });
    }

    const existing = await findConnectionForPlatform(ctx, workspaceId, platform);
    const { clientId, clientSecret } = resolveOAuthAppCredentials(provider, ctx, existing);
    if (!clientId || !clientSecret) {
      const acceptsHtml = request.headers.get("accept")?.includes("text/html") ?? false;
      if (acceptsHtml) {
        const dest = new URL("/connections", ctx.appUrl);
        dest.searchParams.set("workspaceId", workspaceId);
        dest.searchParams.set("setup", platform);
        dest.searchParams.set(
          "error",
          `Save your ${provider === "google" ? "Google Client ID & Secret" : "Meta App ID & Secret"} in the BYOK setup card below first, then click Authorize.`
        );
        return Response.redirect(dest.toString(), 302);
      }

      return Response.json(
        {
          error: `Missing complete ${provider === "google" ? "Google Client ID and Client Secret" : "Meta App ID and App Secret"}; configure both workspace BYOK OAuth keys or server environment variables`,
        },
        { status: 400 }
      );
    }

    const stateToken = signOAuthState(
      {
        userId: user.id,
        workspaceId,
        provider,
        platform,
      },
      ctx.sessionSecret
    );
    const redirectUri = buildOAuthRedirectUri(ctx.appUrl, provider);

    let authorizeUrl: URL;
    if (provider === "google") {
      authorizeUrl = new URL(GOOGLE_AUTHORIZE_URL);
      authorizeUrl.searchParams.set("client_id", clientId);
      authorizeUrl.searchParams.set("redirect_uri", redirectUri);
      authorizeUrl.searchParams.set("response_type", "code");
      authorizeUrl.searchParams.set(
        "scope",
        GOOGLE_SCOPES[platform as "youtube" | "gdrive"]
      );
      authorizeUrl.searchParams.set("access_type", "offline");
      authorizeUrl.searchParams.set("prompt", "consent");
      authorizeUrl.searchParams.set("state", stateToken);
    } else {
      const graphVersion = (ctx.oauthEnv.graphApiVersion ?? "v22.0").replace(
        /^\/+|\/+$/g,
        ""
      );
      authorizeUrl = new URL(`https://www.facebook.com/${graphVersion}/dialog/oauth`);
      authorizeUrl.searchParams.set("client_id", clientId);
      authorizeUrl.searchParams.set("redirect_uri", redirectUri);
      authorizeUrl.searchParams.set("response_type", "code");
      authorizeUrl.searchParams.set("scope", META_SCOPES);
      authorizeUrl.searchParams.set("state", stateToken);
    }

    return new Response(null, {
      status: 302,
      headers: {
        location: authorizeUrl.toString(),
        "set-cookie": createOAuthStateCookie(stateToken, ctx.appUrl),
      },
    });
  });
}
