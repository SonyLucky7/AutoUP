import { validateHashtags } from "../seo/generator.js";
import {
  assertHttpsUrl,
  buildBinaryRequestInit,
  emitPublishLog,
  isRecord,
  parseJsonObject,
  PlatformApiError,
  safeFetch,
  safeReadText,
  toCodeValue,
} from "./types.js";
import type {
  AdapterDeps,
  PlatformAdapter,
  PublishContext,
  PublishOutcome,
} from "./types.js";

const YOUTUBE_RESUMABLE_UPLOAD_URL =
  "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status";
const YOUTUBE_PLAYLIST_ITEMS_URL =
  "https://www.googleapis.com/youtube/v3/playlistItems?part=snippet";
const DEFAULT_YOUTUBE_CATEGORY_ID = "22";

function parseGoogleApiError(
  status: number,
  rawBody: string,
  secrets: string[]
): PlatformApiError {
  const parsed = parseJsonObject(rawBody);
  const errorObj = parsed && isRecord(parsed.error) ? parsed.error : undefined;
  const errorsArr = errorObj && Array.isArray(errorObj.errors) ? errorObj.errors : [];
  const firstEntry = isRecord(errorsArr[0]) ? errorsArr[0] : undefined;

  const code = toCodeValue(errorObj?.code) ?? status;
  const reason =
    typeof firstEntry?.reason === "string"
      ? firstEntry.reason
      : typeof errorObj?.status === "string"
        ? errorObj.status
        : undefined;
  const type = typeof firstEntry?.domain === "string" ? firstEntry.domain : undefined;
  const message =
    typeof errorObj?.message === "string" && errorObj.message.trim()
      ? errorObj.message.trim()
      : typeof firstEntry?.message === "string" && firstEntry.message.trim()
        ? firstEntry.message.trim()
        : rawBody.trim() || `YouTube API returned HTTP ${status}`;

  return new PlatformApiError({
    status,
    code,
    reason,
    type,
    message,
    secrets,
  });
}

function formatPublishAt(scheduledAt: Date | string, secrets: string[]): string {
  const date = scheduledAt instanceof Date ? scheduledAt : new Date(scheduledAt);
  if (Number.isNaN(date.getTime())) {
    throw new PlatformApiError({
      status: 400,
      message: "Invalid YouTube scheduledAt timestamp",
      secrets,
    });
  }
  return date.toISOString();
}

export class YouTubeAdapter implements PlatformAdapter {
  readonly platform = "youtube" as const;
  private readonly fetchImpl: typeof fetch;

  constructor(deps: AdapterDeps = {}) {
    this.fetchImpl = deps.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  }

  async publish(ctx: PublishContext): Promise<PublishOutcome> {
    if (ctx.hashtagRule) {
      validateHashtags(ctx.caption, ctx.hashtagRule);
    }

    const accessToken = ctx.credentials.accessToken?.trim();
    if (!accessToken) {
      throw new PlatformApiError({
        status: 401,
        message: "YouTube credentials missing accessToken",
      });
    }
    const secrets = [accessToken];

    const isScheduled = Boolean(ctx.useNativeSchedule && ctx.scheduledAt);
    const publishAt = isScheduled
      ? formatPublishAt(ctx.scheduledAt!, secrets)
      : undefined;
    const contentType = ctx.media.mimeType || "video/mp4";

    const metadata = {
      snippet: {
        title: ctx.title?.trim() || ctx.media.filename,
        description: ctx.description ?? ctx.caption,
        ...(ctx.tags && ctx.tags.length > 0 ? { tags: ctx.tags } : {}),
        categoryId: ctx.categoryId?.trim() || DEFAULT_YOUTUBE_CATEGORY_ID,
      },
      status: {
        privacyStatus: isScheduled ? "private" : "public",
        ...(publishAt ? { publishAt } : {}),
        selfDeclaredMadeForKids: false,
      },
    };

    await emitPublishLog(ctx, "init_container", "INFO", "Initiating YouTube resumable upload", secrets);
    const initRes = await safeFetch(
      this.fetchImpl,
      YOUTUBE_RESUMABLE_UPLOAD_URL,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json; charset=UTF-8",
          "X-Upload-Content-Length": String(ctx.media.bytesSize),
          "X-Upload-Content-Type": contentType,
        },
        body: JSON.stringify(metadata),
      },
      secrets
    );
    const initRaw = await safeReadText(initRes, secrets);
    if (!initRes.ok) {
      throw parseGoogleApiError(initRes.status, initRaw, secrets);
    }

    const location = initRes.headers.get("location")?.trim() ?? "";
    if (!location) {
      throw new PlatformApiError({
        status: 502,
        message: "YouTube resumable upload response missing Location header",
        secrets,
      });
    }
    const uploadUrl = assertHttpsUrl(location, "YouTube resumable upload", secrets);

    await emitPublishLog(ctx, "upload", "INFO", "Uploading video bytes to YouTube", secrets, {
      bytesSize: ctx.media.bytesSize,
    });
    const mediaBody = await ctx.media.getBody();
    const uploadRes = await safeFetch(
      this.fetchImpl,
      uploadUrl,
      buildBinaryRequestInit(
        "PUT",
        {
          "Content-Type": contentType,
          "Content-Length": String(ctx.media.bytesSize),
        },
        mediaBody
      ),
      secrets
    );
    const uploadRaw = await safeReadText(uploadRes, secrets);
    if (!uploadRes.ok) {
      throw parseGoogleApiError(uploadRes.status, uploadRaw, secrets);
    }

    const uploadParsed = parseJsonObject(uploadRaw);
    const videoId = typeof uploadParsed?.id === "string" ? uploadParsed.id.trim() : "";
    if (!videoId) {
      throw new PlatformApiError({
        status: 502,
        message: "YouTube upload response missing video id",
        secrets,
      });
    }

    const playlistId = ctx.playlistId?.trim();
    if (playlistId) {
      await this.addToPlaylist(videoId, playlistId, accessToken, ctx, secrets);
    }

    return {
      externalId: videoId,
      permalink: `https://youtube.com/shorts/${videoId}`,
      simulated: false,
    };
  }

  private async addToPlaylist(
    videoId: string,
    playlistId: string,
    accessToken: string,
    ctx: PublishContext,
    secrets: string[]
  ): Promise<void> {
    try {
      const res = await safeFetch(
        this.fetchImpl,
        YOUTUBE_PLAYLIST_ITEMS_URL,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json; charset=UTF-8",
          },
          body: JSON.stringify({
            snippet: {
              playlistId,
              resourceId: {
                kind: "youtube#video",
                videoId,
              },
            },
          }),
        },
        secrets
      );
      const rawBody = await safeReadText(res, secrets);
      if (!res.ok) {
        const err = parseGoogleApiError(res.status, rawBody, secrets);
        await emitPublishLog(
          ctx,
          "publish",
          "WARN",
          `Uploaded YouTube video ${videoId}, but playlist insert failed: ${err.message}`,
          secrets,
          { playlistId }
        );
        return;
      }
      await emitPublishLog(
        ctx,
        "publish",
        "INFO",
        `Added YouTube video ${videoId} to playlist ${playlistId}`,
        secrets,
        { playlistId }
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await emitPublishLog(
        ctx,
        "publish",
        "WARN",
        `Uploaded YouTube video ${videoId}, but playlist insert errored: ${msg}`,
        secrets,
        { playlistId }
      );
    }
  }
}
