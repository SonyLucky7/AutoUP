import { classifyPublishError } from "../scheduler/errors.js";
import { validateHashtags } from "../seo/generator.js";
import {
  assertHttpsUrl,
  buildBinaryRequestInit,
  buildGraphBase,
  DEFAULT_INSTAGRAM_HASHTAG_RULE,
  defaultSleep,
  emitPublishLog,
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

const DEFAULT_POLL_INTERVAL_MS = 5000;
const DEFAULT_MAX_POLL_ATTEMPTS = 60;
const FATAL_META_CODES = new Set(["190", "102", "5258005"]);
const TRANSIENT_FETCH_FALLBACK_RE =
  /\b2207077\b|video_url|media download|could not fetch|unable to fetch|fetch.*media|download.*fail|readiness/i;

function isFatalMetaError(err: unknown): boolean {
  if (err instanceof PlatformApiError) {
    if (err.status === 401 || err.status === 403) {
      return true;
    }
    const codeStr = err.code !== undefined ? String(err.code) : "";
    const subcodeStr = err.error_subcode !== undefined ? String(err.error_subcode) : "";
    if (FATAL_META_CODES.has(codeStr) || FATAL_META_CODES.has(subcodeStr)) {
      return true;
    }
  }
  return classifyPublishError(err).kind === "PAUSE_NEEDS_ACTION";
}

function isFallbackEligibleIgError(err: unknown): boolean {
  if (isFatalMetaError(err)) {
    return false;
  }
  if (err instanceof PlatformApiError) {
    const codeStr = err.code !== undefined ? String(err.code) : "";
    const subcodeStr = err.error_subcode !== undefined ? String(err.error_subcode) : "";
    if (codeStr === "2207077" || subcodeStr === "2207077") {
      return true;
    }
    if (err.status === 0 || err.status === 429 || err.status >= 500) {
      return true;
    }
    if (TRANSIENT_FETCH_FALLBACK_RE.test(err.message)) {
      return true;
    }
  }
  return classifyPublishError(err).kind === "RETRY_TRANSIENT";
}

function stripUrlQueryStrings(text: string): string {
  return text.replace(/(https?:\/\/[^\s"'<>?#]+)\?[^\s"'<>#]*/gi, "$1?[REDACTED]");
}

interface ContainerStatusResult {
  statusCode: string;
  statusDetail: string;
}

export class InstagramAdapter implements PlatformAdapter {
  readonly platform = "instagram" as const;
  private readonly deps: AdapterDeps;
  private readonly fetchImpl: typeof fetch;
  private readonly sleepImpl: (ms: number) => Promise<void>;
  private readonly pollIntervalMs: number;
  private readonly maxPollAttempts: number;

  constructor(deps: AdapterDeps = {}) {
    this.deps = deps;
    this.fetchImpl = deps.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    this.sleepImpl = deps.sleepImpl ?? defaultSleep;
    this.pollIntervalMs = deps.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.maxPollAttempts = deps.maxPollAttempts ?? DEFAULT_MAX_POLL_ATTEMPTS;
  }

  async publish(ctx: PublishContext): Promise<PublishOutcome> {
    validateHashtags(ctx.caption, ctx.hashtagRule ?? DEFAULT_INSTAGRAM_HASHTAG_RULE);

    const igUserId = ctx.credentials.igUserId?.trim();
    const accessToken = ctx.credentials.accessToken?.trim();
    if (!igUserId) {
      throw new PlatformApiError({
        status: 400,
        message: "Instagram credentials missing igUserId",
      });
    }
    if (!accessToken) {
      throw new PlatformApiError({
        status: 401,
        message: "Instagram credentials missing accessToken",
      });
    }

    const secrets = [accessToken];
    const graphBase = buildGraphBase(this.deps, ctx.credentials);
    let containerId: string | undefined;

    if (ctx.media.publicHttpsUrl?.trim()) {
      const publicUrl = ctx.media.publicHttpsUrl.trim();
      const probeOk = await this.probePublicUrl(publicUrl, ctx, secrets);
      if (probeOk) {
        try {
          containerId = await this.createVideoUrlContainer(
            graphBase,
            igUserId,
            accessToken,
            publicUrl,
            ctx,
            secrets
          );
          await this.pollContainer(graphBase, containerId, accessToken, ctx, secrets);
        } catch (err) {
          if (!isFallbackEligibleIgError(err)) {
            throw err;
          }
          const reason = err instanceof Error ? err.message : String(err);
          await emitPublishLog(
            ctx,
            "init_container",
            "WARN",
            `video_url delivery failed (${reason}); falling back to rupload binary upload`,
            secrets
          );
          containerId = undefined;
        }
      }
    }

    if (!containerId) {
      containerId = await this.uploadViaRupload(graphBase, igUserId, accessToken, ctx, secrets);
    }

    const mediaId = await this.publishContainer(
      graphBase,
      igUserId,
      containerId,
      accessToken,
      ctx,
      secrets
    );
    const permalink = await this.fetchPermalink(graphBase, mediaId, accessToken, ctx, secrets);

    return {
      externalId: mediaId,
      permalink,
      simulated: false,
    };
  }

  private async probePublicUrl(
    publicUrl: string,
    ctx: PublishContext,
    secrets: string[]
  ): Promise<boolean> {
    if (!publicUrl.toLowerCase().startsWith("https://")) {
      await emitPublishLog(
        ctx,
        "init_container",
        "WARN",
        "publicHttpsUrl is not https; falling back to rupload",
        secrets
      );
      return false;
    }
    try {
      const res = await this.fetchImpl(publicUrl, {
        method: "GET",
        headers: { Range: "bytes=0-1" },
      });
      await res.body?.cancel?.().catch(() => {});
      if (res.status === 200 || res.status === 206) {
        await emitPublishLog(
          ctx,
          "init_container",
          "INFO",
          `Range probe succeeded with HTTP ${res.status}`,
          secrets
        );
        return true;
      }
      await emitPublishLog(
        ctx,
        "init_container",
        "WARN",
        `Range probe returned HTTP ${res.status}; falling back to rupload`,
        secrets
      );
      return false;
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      const safeMsg = stripUrlQueryStrings(rawMsg);
      await emitPublishLog(
        ctx,
        "init_container",
        "WARN",
        `Range probe failed (${safeMsg}); falling back to rupload`,
        secrets
      );
      return false;
    }
  }

  private async createVideoUrlContainer(
    graphBase: string,
    igUserId: string,
    accessToken: string,
    publicUrl: string,
    ctx: PublishContext,
    secrets: string[]
  ): Promise<string> {
    await emitPublishLog(ctx, "init_container", "INFO", "Creating Instagram REELS container via video_url", secrets);
    const body = new URLSearchParams({
      media_type: "REELS",
      video_url: publicUrl,
      caption: ctx.caption,
      share_to_feed: "true",
    });

    const res = await safeFetch(
      this.fetchImpl,
      `${graphBase}/${encodeURIComponent(igUserId)}/media`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: body.toString(),
      },
      secrets
    );
    const rawBody = await safeReadText(res, secrets);
    if (!res.ok) {
      throw parseMetaApiError(res.status, rawBody, secrets);
    }

    const parsed = parseJsonObject(rawBody);
    const containerId = typeof parsed?.id === "string" ? parsed.id.trim() : "";
    if (!containerId) {
      throw new PlatformApiError({
        status: 502,
        message: "Instagram media container creation did not return an id",
        secrets,
      });
    }
    return containerId;
  }

  private async uploadViaRupload(
    graphBase: string,
    igUserId: string,
    accessToken: string,
    ctx: PublishContext,
    secrets: string[]
  ): Promise<string> {
    await emitPublishLog(ctx, "init_container", "INFO", "Creating Instagram resumable REELS container", secrets);
    const body = new URLSearchParams({
      media_type: "REELS",
      upload_type: "resumable",
      caption: ctx.caption,
      share_to_feed: "true",
    });

    const initRes = await safeFetch(
      this.fetchImpl,
      `${graphBase}/${encodeURIComponent(igUserId)}/media`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: body.toString(),
      },
      secrets
    );
    const initRaw = await safeReadText(initRes, secrets);
    if (!initRes.ok) {
      throw parseMetaApiError(initRes.status, initRaw, secrets);
    }

    const initParsed = parseJsonObject(initRaw);
    const containerId = typeof initParsed?.id === "string" ? initParsed.id.trim() : "";
    const uploadUri = typeof initParsed?.uri === "string" ? initParsed.uri.trim() : "";
    if (!containerId || !uploadUri) {
      throw new PlatformApiError({
        status: 502,
        message: "Instagram resumable container response missing id or uri",
        secrets,
      });
    }
    const safeUploadUri = assertHttpsUrl(uploadUri, "Instagram rupload", secrets);

    await emitPublishLog(ctx, "upload", "INFO", "Uploading Reel bytes via Instagram rupload", secrets, {
      bytesSize: ctx.media.bytesSize,
    });
    const mediaBody = await ctx.media.getBody();
    const uploadRes = await safeFetch(
      this.fetchImpl,
      safeUploadUri,
      buildBinaryRequestInit(
        "POST",
        {
          Authorization: `OAuth ${accessToken}`,
          offset: "0",
          file_size: String(ctx.media.bytesSize),
          "Content-Type": ctx.media.mimeType || "application/octet-stream",
        },
        mediaBody
      ),
      secrets
    );
    const uploadRaw = await safeReadText(uploadRes, secrets);

    let alreadyFinished = false;
    if (!uploadRes.ok) {
      const uploadErr = parseMetaApiError(uploadRes.status, uploadRaw, secrets);
      // Meta rupload occasionally returns HTTP 400 while still accepting the upload into the container.
      if (uploadRes.status === 400 && !isFatalMetaError(uploadErr)) {
        const containerStatus = await this.getContainerStatus(
          graphBase,
          containerId,
          accessToken,
          secrets
        );
        if (containerStatus.statusCode === "FINISHED" || containerStatus.statusCode === "PUBLISHED") {
          await emitPublishLog(
            ctx,
            "upload",
            "WARN",
            `Instagram rupload returned HTTP 400, but container is ${containerStatus.statusCode}; continuing`,
            secrets
          );
          alreadyFinished = true;
        } else if (containerStatus.statusCode === "IN_PROGRESS") {
          await emitPublishLog(
            ctx,
            "upload",
            "WARN",
            "Instagram rupload returned HTTP 400, but container is IN_PROGRESS; continuing to poll",
            secrets
          );
        } else {
          throw uploadErr;
        }
      } else {
        throw uploadErr;
      }
    }

    if (!alreadyFinished) {
      await this.pollContainer(graphBase, containerId, accessToken, ctx, secrets);
    }

    return containerId;
  }

  private async getContainerStatus(
    graphBase: string,
    containerId: string,
    accessToken: string,
    secrets: string[]
  ): Promise<ContainerStatusResult> {
    const res = await safeFetch(
      this.fetchImpl,
      `${graphBase}/${encodeURIComponent(containerId)}?fields=status_code,status`,
      {
        method: "GET",
        headers: { Authorization: `Bearer ${accessToken}` },
      },
      secrets
    );
    const rawBody = await safeReadText(res, secrets);
    if (!res.ok) {
      throw parseMetaApiError(res.status, rawBody, secrets);
    }

    const parsed = parseJsonObject(rawBody);
    const statusCode =
      typeof parsed?.status_code === "string" ? parsed.status_code.trim().toUpperCase() : "";
    const statusDetail = typeof parsed?.status === "string" ? parsed.status.trim() : "";
    return { statusCode, statusDetail };
  }

  private async pollContainer(
    graphBase: string,
    containerId: string,
    accessToken: string,
    ctx: PublishContext,
    secrets: string[]
  ): Promise<void> {
    for (let attempt = 1; attempt <= this.maxPollAttempts; attempt += 1) {
      const { statusCode, statusDetail } = await this.getContainerStatus(
        graphBase,
        containerId,
        accessToken,
        secrets
      );

      if (statusCode === "FINISHED" || statusCode === "PUBLISHED") {
        await emitPublishLog(
          ctx,
          "poll",
          "INFO",
          `Instagram container ${containerId} ready (${statusCode})`,
          secrets,
          { attempt }
        );
        return;
      }

      if (statusCode === "ERROR" || statusCode === "EXPIRED") {
        throw new PlatformApiError({
          status: 400,
          message: `Instagram container ${containerId} failed with ${statusCode}${statusDetail ? `: ${statusDetail}` : ""}`,
          secrets,
        });
      }

      await emitPublishLog(
        ctx,
        "poll",
        "INFO",
        `Waiting for Instagram container ${containerId} (${statusCode || "UNKNOWN"})`,
        secrets,
        { attempt }
      );
      if (attempt < this.maxPollAttempts) {
        await this.sleepImpl(this.pollIntervalMs);
      }
    }

    throw new PlatformApiError({
      status: 504,
      message: `Instagram container ${containerId} timed out waiting to finish`,
      secrets,
    });
  }

  private async publishContainer(
    graphBase: string,
    igUserId: string,
    containerId: string,
    accessToken: string,
    ctx: PublishContext,
    secrets: string[]
  ): Promise<string> {
    await emitPublishLog(ctx, "publish", "INFO", `Publishing Instagram container ${containerId}`, secrets);
    const body = new URLSearchParams({ creation_id: containerId });

    const res = await safeFetch(
      this.fetchImpl,
      `${graphBase}/${encodeURIComponent(igUserId)}/media_publish`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: body.toString(),
      },
      secrets
    );
    const rawBody = await safeReadText(res, secrets);
    if (!res.ok) {
      throw parseMetaApiError(res.status, rawBody, secrets);
    }

    const parsed = parseJsonObject(rawBody);
    const mediaId = typeof parsed?.id === "string" ? parsed.id.trim() : "";
    if (!mediaId) {
      throw new PlatformApiError({
        status: 502,
        message: "Instagram media_publish response did not return an id",
        secrets,
      });
    }
    return mediaId;
  }

  private async fetchPermalink(
    graphBase: string,
    mediaId: string,
    accessToken: string,
    ctx: PublishContext,
    secrets: string[]
  ): Promise<string> {
    try {
      const res = await safeFetch(
        this.fetchImpl,
        `${graphBase}/${encodeURIComponent(mediaId)}?fields=permalink`,
        {
          method: "GET",
          headers: { Authorization: `Bearer ${accessToken}` },
        },
        secrets
      );
      const rawBody = await safeReadText(res, secrets);
      if (!res.ok) {
        const err = parseMetaApiError(res.status, rawBody, secrets);
        await emitPublishLog(
          ctx,
          "publish",
          "WARN",
          `Published Instagram media ${mediaId}, but permalink lookup failed: ${err.message}`,
          secrets
        );
        return "";
      }
      const parsed = parseJsonObject(rawBody);
      return typeof parsed?.permalink === "string" ? parsed.permalink.trim() : "";
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await emitPublishLog(
        ctx,
        "publish",
        "WARN",
        `Published Instagram media ${mediaId}, but permalink lookup errored: ${msg}`,
        secrets
      );
      return "";
    }
  }
}
