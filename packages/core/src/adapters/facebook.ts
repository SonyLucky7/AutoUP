import { validateHashtags } from "../seo/generator.js";
import {
  assertHttpsUrl,
  buildBinaryRequestInit,
  buildGraphBase,
  emitPublishLog,
  isRecord,
  parseJsonObject,
  parseMetaApiError,
  PlatformApiError,
  safeFetch,
  safeReadText,
} from "./types.js";
import type {
  AdapterDeps,
  PlatformAdapter,
  PublishContext,
  PublishOutcome,
} from "./types.js";

const MAX_ACCOUNT_PAGES = 10;

export class FacebookPageAdapter implements PlatformAdapter {
  readonly platform = "facebook" as const;
  private readonly deps: AdapterDeps;
  private readonly fetchImpl: typeof fetch;

  constructor(deps: AdapterDeps = {}) {
    this.deps = deps;
    this.fetchImpl = deps.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  }

  async publish(ctx: PublishContext): Promise<PublishOutcome> {
    if (ctx.hashtagRule) {
      validateHashtags(ctx.caption, ctx.hashtagRule);
    }

    const pageId = ctx.credentials.pageId?.trim();
    if (!pageId) {
      throw new PlatformApiError({
        status: 400,
        message: "Facebook Page credentials missing pageId",
      });
    }

    const graphBase = buildGraphBase(this.deps, ctx.credentials);
    const secrets: string[] = [];
    const suppliedPageToken = ctx.credentials.pageAccessToken?.trim();
    const userToken = ctx.credentials.accessToken?.trim();
    if (suppliedPageToken) {
      secrets.push(suppliedPageToken);
    }
    if (userToken) {
      secrets.push(userToken);
    }

    let pageToken = suppliedPageToken;
    if (!pageToken) {
      if (!userToken) {
        throw new PlatformApiError({
          status: 401,
          message: "Facebook Page credentials missing pageAccessToken or accessToken",
        });
      }
      await this.assertPagesManagePosts(graphBase, userToken, secrets);
      pageToken = await this.resolvePageAccessToken(graphBase, pageId, userToken, ctx, secrets);
      secrets.push(pageToken);
    }

    await emitPublishLog(ctx, "init_container", "INFO", "Starting Facebook Page Reel upload", secrets);
    const startBody = new URLSearchParams({ upload_phase: "start" });
    const startRes = await safeFetch(
      this.fetchImpl,
      `${graphBase}/${encodeURIComponent(pageId)}/video_reels`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${pageToken}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: startBody.toString(),
      },
      secrets
    );
    const startRaw = await safeReadText(startRes, secrets);
    if (!startRes.ok) {
      throw parseMetaApiError(startRes.status, startRaw, secrets);
    }

    const startParsed = parseJsonObject(startRaw);
    const videoId = typeof startParsed?.video_id === "string" ? startParsed.video_id.trim() : "";
    const uploadUrl = typeof startParsed?.upload_url === "string" ? startParsed.upload_url.trim() : "";
    if (!videoId || !uploadUrl) {
      throw new PlatformApiError({
        status: 502,
        message: "Facebook video_reels start response missing video_id or upload_url",
        secrets,
      });
    }
    const safeUploadUrl = assertHttpsUrl(uploadUrl, "Facebook video_reels upload", secrets);

    await emitPublishLog(ctx, "upload", "INFO", "Uploading Reel bytes to Facebook", secrets, {
      videoId,
      bytesSize: ctx.media.bytesSize,
    });
    const mediaBody = await ctx.media.getBody();
    const uploadRes = await safeFetch(
      this.fetchImpl,
      safeUploadUrl,
      buildBinaryRequestInit(
        "POST",
        {
          Authorization: `OAuth ${pageToken}`,
          offset: "0",
          file_size: String(ctx.media.bytesSize),
          "Content-Type": ctx.media.mimeType || "application/octet-stream",
        },
        mediaBody
      ),
      secrets
    );
    const uploadRaw = await safeReadText(uploadRes, secrets);
    if (!uploadRes.ok) {
      throw parseMetaApiError(uploadRes.status, uploadRaw, secrets);
    }

    await emitPublishLog(ctx, "publish", "INFO", `Publishing Facebook Reel ${videoId}`, secrets);
    const finishBody = new URLSearchParams({
      upload_phase: "finish",
      video_id: videoId,
      video_state: "PUBLISHED",
      description: ctx.caption,
    });
    const finishRes = await safeFetch(
      this.fetchImpl,
      `${graphBase}/${encodeURIComponent(pageId)}/video_reels`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${pageToken}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: finishBody.toString(),
      },
      secrets
    );
    const finishRaw = await safeReadText(finishRes, secrets);
    if (!finishRes.ok) {
      throw parseMetaApiError(finishRes.status, finishRaw, secrets);
    }

    const finishParsed = parseJsonObject(finishRaw);
    if (finishParsed?.success === false) {
      throw new PlatformApiError({
        status: 502,
        message: `Facebook video_reels finish returned success=false for video ${videoId}`,
        secrets,
      });
    }

    return {
      externalId: videoId,
      permalink: `https://www.facebook.com/reel/${videoId}/`,
      simulated: false,
    };
  }

  private async assertPagesManagePosts(
    graphBase: string,
    userToken: string,
    secrets: string[]
  ): Promise<void> {
    const res = await safeFetch(
      this.fetchImpl,
      `${graphBase}/me/permissions`,
      {
        method: "GET",
        headers: { Authorization: `Bearer ${userToken}` },
      },
      secrets
    );
    const rawBody = await safeReadText(res, secrets);
    if (!res.ok) {
      throw parseMetaApiError(res.status, rawBody, secrets);
    }

    const parsed = parseJsonObject(rawBody);
    const entries = Array.isArray(parsed?.data) ? parsed.data : [];
    const granted = entries.some(
      (entry) =>
        isRecord(entry) &&
        entry.permission === "pages_manage_posts" &&
        entry.status === "granted"
    );
    if (!granted) {
      throw new PlatformApiError({
        status: 403,
        code: 200,
        type: "OAuthException",
        message: "Missing required Facebook permission: pages_manage_posts",
        secrets,
      });
    }
  }

  private async resolvePageAccessToken(
    graphBase: string,
    pageId: string,
    userToken: string,
    ctx: PublishContext,
    secrets: string[]
  ): Promise<string> {
    const expectedOrigin = new URL(graphBase).origin;
    let nextUrl: string | undefined = `${graphBase}/me/accounts?fields=id,access_token,name`;

    for (let page = 0; page < MAX_ACCOUNT_PAGES && nextUrl; page += 1) {
      const res = await safeFetch(
        this.fetchImpl,
        nextUrl,
        {
          method: "GET",
          headers: { Authorization: `Bearer ${userToken}` },
        },
        secrets
      );
      const rawBody = await safeReadText(res, secrets);
      if (!res.ok) {
        throw parseMetaApiError(res.status, rawBody, secrets);
      }

      const parsed = parseJsonObject(rawBody);
      const accounts = Array.isArray(parsed?.data) ? parsed.data : [];
      for (const account of accounts) {
        if (
          isRecord(account) &&
          String(account.id ?? "") === pageId &&
          typeof account.access_token === "string" &&
          account.access_token.trim()
        ) {
          return account.access_token.trim();
        }
      }

      const paging = isRecord(parsed?.paging) ? parsed.paging : undefined;
      const candidateNext = typeof paging?.next === "string" ? paging.next.trim() : "";
      if (!candidateNext) {
        break;
      }
      try {
        const parsedNext = new URL(candidateNext);
        if (parsedNext.protocol !== "https:" || parsedNext.origin !== expectedOrigin) {
          await emitPublishLog(
            ctx,
            "token_refresh",
            "WARN",
            "Stopping Facebook /me/accounts pagination because paging.next failed HTTPS/same-origin guard",
            secrets
          );
          nextUrl = undefined;
        } else {
          for (const key of Array.from(parsedNext.searchParams.keys())) {
            if (key.toLowerCase() === "access_token") {
              parsedNext.searchParams.delete(key);
            }
          }
          nextUrl = parsedNext.toString();
        }
      } catch {
        await emitPublishLog(
          ctx,
          "token_refresh",
          "WARN",
          "Stopping Facebook /me/accounts pagination because paging.next is not a valid URL",
          secrets
        );
        nextUrl = undefined;
      }
    }

    throw new PlatformApiError({
      status: 404,
      message: `Facebook Page ${pageId} not found in /me/accounts`,
      secrets,
    });
  }
}
