import { createReadStream, promises as fs, type ReadStream } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { and, desc, eq } from "drizzle-orm";
import type { CryptoVault } from "@autoup/core/crypto";
import {
  claimNextJobs,
  mediaAssets,
  platformConnections,
  publishJobs,
  publishLogs,
  recoverStaleLocks,
  scheduleRules,
  trendSnapshots,
  workspaces,
  type AutoUpDb,
  type ConnectionRow,
  type PublishJobRow,
  type PublishLogLevel,
  type PublishLogStep,
  type PublishPlatform,
  type ScheduleRuleRow,
  type TrendSnapshotRow,
  type WorkspaceRow,
} from "@autoup/core/db";
import {
  buildDriveMediaDownloadUrl,
  createR2Client,
  type R2Config,
} from "@autoup/core/media";
import { downloadToTempFile } from "@autoup/core/node";
import { classifyPublishError, retryBackoffMinutes } from "@autoup/core/scheduler";
import {
  generatePlatformSeo,
  MetaTrendApiError,
  refreshLiveIgTrends,
  type SeoAiConfig,
  type TrendReport,
} from "@autoup/core/seo";
import {
  createAdapter,
  PlatformApiError,
  redactSecrets,
  type AdapterDeps,
  type PlatformAdapter,
  type PublishContext,
  type PublishCredentials,
  type PublishMedia,
} from "@autoup/core/adapters";
import { ensureFreshConnectionCredentials, type OAuthEnv } from "./oauth.js";

const SIX_HOURS_MS = 6 * 60 * 60 * 1000;
const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;
const DEFAULT_STALE_LOCK_MINUTES = 15;
const DEFAULT_BATCH_SIZE = 5;
const DEFAULT_GRACE_MINUTES = 180;
const DEFAULT_MAX_HASHTAGS = 5;

export interface WorkerDeps {
  oauthEnv?: OAuthEnv;
  r2Config?: R2Config;
  fetchImpl?: typeof fetch;
  adapterDeps?: AdapterDeps;
  adapterFactory?: (
    platform: PublishPlatform,
    dryRun: boolean,
    deps?: AdapterDeps
  ) => PlatformAdapter;
  staleLockMinutes?: number;
  batchSize?: number;
  graphApiVersion?: string;
}

interface WebhookPayload {
  event: "NEEDS_ACTION" | "JOB_FAILED";
  workspaceId: string;
  connectionId: string;
  jobId: string;
  platform: PublishPlatform;
  slotKey: string;
  status: "NEEDS_ACTION" | "FAILED";
  errorCode: string;
  errorMessage: string;
  actionHint: string;
  attempts: number;
  occurredAt: string;
}

function toTrendReport(snapshot: TrendSnapshotRow): TrendReport {
  const tagScores: Record<string, number> = {};
  for (const entry of snapshot.rankedTagsJson) {
    tagScores[entry.tag] = entry.score;
  }
  return {
    updatedAt: snapshot.fetchedAt.toISOString(),
    samplePostsAnalyzed: snapshot.samplePostsAnalyzed,
    seedIds: {},
    tagScores,
    rankedTags: snapshot.rankedTagsJson,
  };
}

function parseCsvTags(csv: string | null | undefined): string[] {
  if (!csv) {
    return [];
  }
  return csv
    .split(/[,;|]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function sanitizeFilename(filename: string): string {
  const base = path.basename(filename).replace(/[^a-zA-Z0-9._-]/g, "_");
  return base || "media.mp4";
}

function resolveWebhookUrl(vault: CryptoVault, encrypted: string | null): string | null {
  if (!encrypted) {
    return null;
  }
  try {
    const decrypted = vault.decryptJson<unknown>(encrypted);
    const candidate =
      typeof decrypted === "string"
        ? decrypted.trim()
        : decrypted && typeof decrypted === "object" && "url" in decrypted && typeof decrypted.url === "string"
          ? decrypted.url.trim()
          : "";
    if (!candidate) {
      return null;
    }
    const parsed = new URL(candidate);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function isFatalTrendError(err: unknown): boolean {
  if (err instanceof MetaTrendApiError && err.isFatalAuth) {
    return true;
  }
  return classifyPublishError(err).kind === "PAUSE_NEEDS_ACTION";
}

async function resolveOptionalAiConfig(
  db: AutoUpDb,
  vault: CryptoVault,
  workspaceId: string,
  fetchImpl: typeof fetch,
  knownSecrets: string[]
): Promise<SeoAiConfig | null> {
  const [aiConn] = await db
    .select()
    .from(platformConnections)
    .where(
      and(
        eq(platformConnections.workspaceId, workspaceId),
        eq(platformConnections.platform, "ai_llm"),
        eq(platformConnections.status, "CONNECTED")
      )
    )
    .limit(1);

  if (!aiConn) {
    return null;
  }
  try {
    const decrypted = vault.decryptJson<Record<string, unknown>>(aiConn.credentialsEncrypted);
    const provider = decrypted.provider;
    const apiKey = typeof decrypted.apiKey === "string" ? decrypted.apiKey.trim() : "";
    if ((provider === "openai" || provider === "gemini") && apiKey) {
      knownSecrets.push(apiKey);
      return {
        provider,
        apiKey,
        model: typeof decrypted.model === "string" ? decrypted.model.trim() : undefined,
        baseUrl: typeof decrypted.baseUrl === "string" ? decrypted.baseUrl.trim() : undefined,
        fetchImpl,
      };
    }
  } catch {
    return null;
  }
  return null;
}

async function selectActiveRule(
  db: AutoUpDb,
  workspaceId: string,
  platform: PublishPlatform
): Promise<ScheduleRuleRow | undefined> {
  const activeRules = await db
    .select()
    .from(scheduleRules)
    .where(and(eq(scheduleRules.workspaceId, workspaceId), eq(scheduleRules.active, true)));

  return (
    activeRules.find((rule) => Array.isArray(rule.platformsJson) && rule.platformsJson.includes(platform)) ??
    activeRules[0]
  );
}

async function recordLog(
  db: AutoUpDb,
  jobId: string,
  knownSecrets: string[],
  step: PublishLogStep,
  level: PublishLogLevel,
  message: string,
  meta?: Record<string, unknown>
): Promise<void> {
  await db.insert(publishLogs).values({
    jobId,
    level,
    step,
    message: redactSecrets(message, knownSecrets),
    metaJson: meta ?? null,
  });
}

async function sendWebhookAlert(
  vault: CryptoVault,
  workspace: WorkspaceRow | undefined,
  payload: WebhookPayload,
  fetchImpl: typeof fetch,
  knownSecrets: string[],
  logWarn: (message: string) => Promise<void>
): Promise<void> {
  if (!workspace?.webhookUrlEncrypted) {
    return;
  }
  const webhookUrl = resolveWebhookUrl(vault, workspace.webhookUrlEncrypted);
  if (!webhookUrl) {
    await logWarn("Skipping webhook alert because decrypted webhook URL is invalid");
    return;
  }
  knownSecrets.push(webhookUrl);
  try {
    const res = await fetchImpl(webhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      await logWarn(`Webhook alert returned HTTP ${res.status}`);
    }
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    await logWarn(`Webhook alert delivery failed: ${redactSecrets(rawMsg, knownSecrets)}`);
  }
}

export async function executeClaimedJob(
  db: AutoUpDb,
  vault: CryptoVault,
  job: PublishJobRow,
  deps: WorkerDeps = {}
): Promise<void> {
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const oauthEnv = deps.oauthEnv ?? {};
  const nextAttempt = job.attempts + 1;
  const knownSecrets: string[] = [];
  const openStreams: ReadStream[] = [];
  let tempDir: string | null = null;
  let workspace: WorkspaceRow | undefined;
  let connection: ConnectionRow | undefined;
  let authFailureConnection: ConnectionRow | undefined;
  let rule: ScheduleRuleRow | undefined;
  let resolvedCaption: string | null = job.resolvedCaption;
  let resolvedTitle: string | null = job.resolvedTitle;
  let resolvedTags: string | null = job.resolvedTags;

  let persistedAttempts = job.attempts;
  const ensureTempDir = async (): Promise<string> => {
    if (!tempDir) {
      tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "autoup-job-"));
    }
    return tempDir;
  };

  const appendLog = (
    step: PublishLogStep,
    level: PublishLogLevel,
    message: string,
    meta?: Record<string, unknown>
  ): Promise<void> => recordLog(db, job.id, knownSecrets, step, level, message, meta);

  try {
    const [wsRow] = await db
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, job.workspaceId))
      .limit(1);
    workspace = wsRow;
    if (!workspace) {
      throw new PlatformApiError({
        status: 404,
        message: `Workspace ${job.workspaceId} not found`,
      });
    }

    const [connRow] = await db
      .select()
      .from(platformConnections)
      .where(eq(platformConnections.id, job.connectionId))
      .limit(1);
    connection = connRow;
    authFailureConnection = connRow;
    if (!connection) {
      throw new PlatformApiError({
        status: 404,
        message: `Platform connection ${job.connectionId} not found`,
      });
    }

    // Guard against another job in the same claimed batch having just paused this connection.
    if (connection.status !== "CONNECTED") {
      const pauseReason = `Connection ${connection.id} is ${connection.status}; skipping publish`;
      await appendLog("token_refresh", "WARN", pauseReason);
      await db
        .update(publishJobs)
        .set({
          status: "NEEDS_ACTION",
          lockedBy: null,
          lockedAt: null,
          lastErrorCode: "CONNECTION_PAUSED",
          lastErrorMessage: pauseReason,
        })
        .where(eq(publishJobs.id, job.id));
      return;
    }

    // Persist incremented attempt count only after confirming the connection is active,
    // so skipped same-batch jobs do not burn attempts while stale-lock recovery still respects max_attempts.
    await db
      .update(publishJobs)
      .set({ attempts: nextAttempt })
      .where(eq(publishJobs.id, job.id));
    persistedAttempts = nextAttempt;

    const [asset] = await db
      .select()
      .from(mediaAssets)
      .where(eq(mediaAssets.id, job.assetId))
      .limit(1);
    if (!asset) {
      throw new PlatformApiError({
        status: 404,
        message: `Media asset ${job.assetId} not found`,
      });
    }

    rule = await selectActiveRule(db, workspace.id, job.platform);

    let publishCredentials: PublishCredentials = {};
    if (!workspace.dryRun) {
      const freshCreds = await ensureFreshConnectionCredentials(
        db,
        vault,
        connection,
        oauthEnv,
        fetchImpl
      );
      if (freshCreds.accessToken) {
        knownSecrets.push(freshCreds.accessToken);
      }
      if (freshCreds.pageAccessToken) {
        knownSecrets.push(freshCreds.pageAccessToken);
      }
      if (freshCreds.refreshed) {
        await appendLog("token_refresh", "INFO", `Refreshed ${connection.platform} credentials`);
      }
      publishCredentials = {
        accessToken: freshCreds.accessToken,
        pageAccessToken: freshCreds.pageAccessToken,
        igUserId: freshCreds.igUserId,
        pageId: freshCreds.pageId,
        graphApiVersion: freshCreds.graphApiVersion ?? deps.graphApiVersion ?? oauthEnv.graphApiVersion,
      };
    }

    const hasExplicitCaption = Boolean(job.resolvedCaption?.trim());
    const hasExplicitTitle = job.platform !== "youtube" || Boolean(job.resolvedTitle?.trim());

    let caption: string;
    let title: string | undefined;
    let description: string;
    let tags: string[] | undefined;

    if (hasExplicitCaption && hasExplicitTitle) {
      caption = job.resolvedCaption!.trim();
      title = job.resolvedTitle?.trim() || undefined;
      description = caption;
      const explicitTags = parseCsvTags(job.resolvedTags);
      tags = explicitTags.length > 0 ? explicitTags : undefined;
      await appendLog("seo", "INFO", "Using pre-resolved job caption and metadata");
    } else {
      // Load cached trend snapshot and refresh IG trends only when SEO generation actually runs.
      let trendReport: TrendReport | null = null;
      if (job.platform === "instagram" || job.platform === "youtube") {
        const [latestSnapshot] = await db
          .select()
          .from(trendSnapshots)
          .where(
            and(
              eq(trendSnapshots.workspaceId, workspace.id),
              eq(trendSnapshots.platform, job.platform)
            )
          )
          .orderBy(desc(trendSnapshots.fetchedAt))
          .limit(1);

        const now = new Date();
        const hasFreshSnapshot = Boolean(latestSnapshot && latestSnapshot.expiresAt > now);
        if (hasFreshSnapshot && latestSnapshot) {
          trendReport = toTrendReport(latestSnapshot);
        } else if (
          job.platform === "instagram" &&
          !workspace.dryRun &&
          publishCredentials.igUserId &&
          publishCredentials.accessToken
        ) {
          const assetSeeds = parseCsvTags(asset.tagsCsv).slice(0, 3);
          const seedTags = assetSeeds.length > 0 ? assetSeeds : ["reels", "trending", "viral"];
          try {
            const freshReport = await refreshLiveIgTrends({
              igUserId: publishCredentials.igUserId,
              accessToken: publishCredentials.accessToken,
              seedTags,
              apiVersion: publishCredentials.graphApiVersion,
              fetchImpl,
            });
            trendReport = freshReport;
            await db.insert(trendSnapshots).values({
              workspaceId: workspace.id,
              platform: "instagram",
              seedTagsJson: seedTags,
              rankedTagsJson: freshReport.rankedTags,
              samplePostsAnalyzed: freshReport.samplePostsAnalyzed,
              fetchedAt: now,
              expiresAt: new Date(now.getTime() + SIX_HOURS_MS),
            });
            await appendLog("seo", "INFO", "Refreshed live Instagram trend snapshot", {
              samplePostsAnalyzed: freshReport.samplePostsAnalyzed,
              rankedTagCount: freshReport.rankedTags.length,
            });
          } catch (err) {
            if (isFatalTrendError(err)) {
              throw err;
            }
            const rawMsg = err instanceof Error ? err.message : String(err);
            await appendLog(
              "seo",
              "WARN",
              `Instagram trend refresh failed (${redactSecrets(rawMsg, knownSecrets)}); falling back to cached snapshot`
            );
            if (latestSnapshot) {
              trendReport = toTrendReport(latestSnapshot);
            }
          }
        } else if (latestSnapshot) {
          trendReport = toTrendReport(latestSnapshot);
        }
      }

      const aiConfig = workspace.dryRun
        ? null
        : await resolveOptionalAiConfig(db, vault, workspace.id, fetchImpl, knownSecrets);
      const generated = await generatePlatformSeo({
        platform: job.platform,
        filename: asset.filename,
        title: asset.title,
        description: asset.description,
        existingTags: asset.tagsCsv,
        featuredSubjects: asset.featuredSubjects,
        category: asset.category,
        orderIndex: asset.sortOrder,
        trendReport,
        rule: rule
          ? {
              maxHashtags: rule.maxHashtags,
              lowercaseTagsOnly: rule.lowercaseTagsOnly,
              igKeywordTemplate: rule.igKeywordTemplate,
            }
          : undefined,
        aiConfig,
      });
      caption = hasExplicitCaption ? job.resolvedCaption!.trim() : generated.caption;
      title = job.resolvedTitle?.trim() || generated.title;
      description = hasExplicitCaption ? job.resolvedCaption!.trim() : generated.description;
      const explicitTags = parseCsvTags(job.resolvedTags);
      tags = explicitTags.length > 0 ? explicitTags : generated.tags;
      await appendLog("seo", "INFO", `Resolved ${job.platform} SEO metadata`, {
        hashtagCount: generated.hashtags.length,
        usedAi: generated.usedAi,
      });
    }

    resolvedCaption = caption;
    resolvedTitle = title ?? null;
    resolvedTags = tags ? tags.join(",") : null;

    let media: PublishMedia;
    if (workspace.dryRun) {
      const dryRunBytes = new Uint8Array(0);
      media = {
        filename: asset.filename,
        mimeType: asset.mimeType || "video/mp4",
        bytesSize: asset.bytesSize ?? 0,
        getBody: async () => dryRunBytes,
      };
    } else if (asset.sourceType === "r2") {
      if (!deps.r2Config) {
        throw new PlatformApiError({
          status: 500,
          message: "R2 configuration is required to publish R2-backed media assets",
        });
      }
      knownSecrets.push(deps.r2Config.accessKeyId, deps.r2Config.secretAccessKey);
      const r2 = createR2Client(deps.r2Config);
      let bytesSize = asset.bytesSize ?? 0;
      if (!bytesSize) {
        const meta = await r2.headObject(asset.sourceKey);
        if (meta) {
          bytesSize = meta.bytesSize;
        }
      }
      const presignedGetUrl = await r2.presignGetUrl(asset.sourceKey, 3600);
      knownSecrets.push(presignedGetUrl);
      const publicHttpsUrl = r2.getPublicUrl(asset.sourceKey) ?? presignedGetUrl;
      media = {
        filename: asset.filename,
        mimeType: asset.mimeType || "video/mp4",
        bytesSize,
        publicHttpsUrl,
        getBody: async () => {
          const dir = await ensureTempDir();
          const destPath = path.join(dir, sanitizeFilename(asset.filename));
          const bytesWritten = await downloadToTempFile(presignedGetUrl, {}, destPath, fetchImpl);
          await appendLog("download", "INFO", "Downloaded media asset from R2", {
            bytesSize: bytesWritten,
          });
          const stream = createReadStream(destPath);
          openStreams.push(stream);
          return Readable.toWeb(stream) as ReadableStream<Uint8Array>;
        },
      };
    } else {
      const driveConns = await db
        .select()
        .from(platformConnections)
        .where(
          and(
            eq(platformConnections.workspaceId, workspace.id),
            eq(platformConnections.platform, "gdrive")
          )
        );
      const driveConn = driveConns.find((c) => c.status === "CONNECTED");
      if (!driveConn) {
        const pausedDrive = driveConns.find((c) => c.status === "NEEDS_ACTION");
        if (pausedDrive) {
          const pauseReason = `Google Drive connection ${pausedDrive.id} is NEEDS_ACTION; skipping publish`;
          await appendLog("download", "WARN", pauseReason);
          await db
            .update(publishJobs)
            .set({
              status: "NEEDS_ACTION",
              lockedBy: null,
              lockedAt: null,
              resolvedCaption,
              resolvedTitle,
              resolvedTags,
              lastErrorCode: "DRIVE_CONNECTION_PAUSED",
              lastErrorMessage: pauseReason,
            })
            .where(eq(publishJobs.id, job.id));
          return;
        }
        throw new PlatformApiError({
          status: 404,
          message: `No connected Google Drive source found for workspace ${workspace.id}`,
        });
      }
      authFailureConnection = driveConn;
      let destPath: string;
      let bytesWritten: number;
      try {
        const driveCreds = await ensureFreshConnectionCredentials(
          db,
          vault,
          driveConn,
          oauthEnv,
          fetchImpl
        );
        if (!driveCreds.accessToken) {
          throw new PlatformApiError({
            status: 401,
            message: "Google Drive credentials missing accessToken",
          });
        }
        knownSecrets.push(driveCreds.accessToken);
        const downloadUrl = buildDriveMediaDownloadUrl(asset.sourceKey);
        const dir = await ensureTempDir();
        destPath = path.join(dir, sanitizeFilename(asset.filename));
        bytesWritten = await downloadToTempFile(
          downloadUrl,
          { Authorization: `Bearer ${driveCreds.accessToken}` },
          destPath,
          fetchImpl
        );
      } catch (driveErr) {
        if (classifyPublishError(driveErr).kind === "PAUSE_NEEDS_ACTION") {
          throw driveErr;
        }
        authFailureConnection = connection;
        throw driveErr;
      }
      authFailureConnection = connection;
      await appendLog("download", "INFO", "Downloaded media asset from Google Drive", {
        bytesSize: bytesWritten,
      });
      media = {
        filename: asset.filename,
        mimeType: asset.mimeType || "video/mp4",
        bytesSize: bytesWritten || asset.bytesSize || 0,
        getBody: async () => {
          const stream = createReadStream(destPath);
          openStreams.push(stream);
          return Readable.toWeb(stream) as ReadableStream<Uint8Array>;
        },
      };
    }

    const adapterDeps: AdapterDeps = {
      ...deps.adapterDeps,
      fetchImpl: deps.adapterDeps?.fetchImpl ?? fetchImpl,
      graphApiVersion: deps.adapterDeps?.graphApiVersion ?? deps.graphApiVersion ?? oauthEnv.graphApiVersion,
    };
    const adapter = deps.adapterFactory
      ? deps.adapterFactory(job.platform, workspace.dryRun, adapterDeps)
      : createAdapter(job.platform, workspace.dryRun, adapterDeps);

    const hashtagRule =
      job.platform === "instagram"
        ? {
            maxHashtags: rule?.maxHashtags ?? DEFAULT_MAX_HASHTAGS,
            lowercaseOnly: rule?.lowercaseTagsOnly ?? true,
            exactCount: true,
          }
        : rule
          ? {
              maxHashtags: rule.maxHashtags,
              lowercaseOnly: rule.lowercaseTagsOnly,
            }
          : undefined;

    const ctx: PublishContext = {
      platform: job.platform,
      jobId: job.id,
      caption,
      title,
      description,
      tags,
      scheduledAt: job.scheduledAt,
      useNativeSchedule: rule?.ytUseNativeSchedule ?? false,
      playlistId: rule?.ytDefaultPlaylistId ?? undefined,
      hashtagRule,
      media,
      credentials: publishCredentials,
      onLog: appendLog,
    };

    const outcome = await adapter.publish(ctx);

    await db
      .update(publishJobs)
      .set({
        status: "PUBLISHED",
        publishedExternalId: outcome.externalId,
        publishedPermalink: outcome.permalink,
        publishedAt: new Date(),
        lockedBy: null,
        lockedAt: null,
        resolvedCaption,
        resolvedTitle,
        resolvedTags,
        lastErrorCode: null,
        lastErrorMessage: null,
      })
      .where(eq(publishJobs.id, job.id));
  } catch (err) {
    const retryTier = Math.max(0, persistedAttempts - 1);
    const classified = classifyPublishError(err, retryTier);
    const rawMsg = err instanceof Error ? err.message : String(err);
    const safeMessage = redactSecrets(rawMsg, knownSecrets).slice(0, 1000);

    await appendLog("publish", "ERROR", safeMessage, {
      errorCode: classified.errorCode,
      kind: classified.kind,
      actionHint: classified.actionHint,
      attempt: persistedAttempts,
    });

    const logWebhookWarn = (msg: string): Promise<void> => appendLog("publish", "WARN", msg);

    if (classified.kind === "PAUSE_NEEDS_ACTION") {
      const pausedConn = authFailureConnection ?? connection;
      await db
        .update(publishJobs)
        .set({
          status: "NEEDS_ACTION",
          lockedBy: null,
          lockedAt: null,
          resolvedCaption,
          resolvedTitle,
          resolvedTags,
          lastErrorCode: classified.errorCode,
          lastErrorMessage: safeMessage,
        })
        .where(eq(publishJobs.id, job.id));

      let transitioned = false;
      if (pausedConn) {
        const updatedRows = await db
          .update(platformConnections)
          .set({
            status: "NEEDS_ACTION",
            lastError: `${classified.errorCode}: ${safeMessage}`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(platformConnections.id, pausedConn.id),
              eq(platformConnections.status, "CONNECTED")
            )
          )
          .returning({ id: platformConnections.id });
        transitioned = updatedRows.length > 0;
      }

      if (transitioned) {
        await sendWebhookAlert(
          vault,
          workspace,
          {
            event: "NEEDS_ACTION",
            workspaceId: job.workspaceId,
            connectionId: pausedConn?.id ?? job.connectionId,
            jobId: job.id,
            platform: job.platform,
            slotKey: job.slotKey,
            status: "NEEDS_ACTION",
            errorCode: classified.errorCode,
            errorMessage: safeMessage,
            actionHint: classified.actionHint,
            attempts: persistedAttempts,
            occurredAt: new Date().toISOString(),
          },
          fetchImpl,
          knownSecrets,
          logWebhookWarn
        );
      }
      return;
    }

    if (classified.kind === "RETRY_QUOTA_24H") {
      // Restore attempts so 24h quota deferrals do not exhaust maxAttempts.
      await db
        .update(publishJobs)
        .set({
          status: "RETRY",
          attempts: job.attempts,
          nextRunAt: new Date(Date.now() + TWENTY_FOUR_HOURS_MS),
          lockedBy: null,
          lockedAt: null,
          resolvedCaption,
          resolvedTitle,
          resolvedTags,
          lastErrorCode: classified.errorCode,
          lastErrorMessage: safeMessage,
        })
        .where(eq(publishJobs.id, job.id));
      return;
    }

    if (classified.kind === "RETRY_TRANSIENT") {
      const graceMinutes = rule?.graceMinutes ?? DEFAULT_GRACE_MINUTES;
      const withinGrace = Date.now() - job.scheduledAt.getTime() <= graceMinutes * 60 * 1000;
      if (persistedAttempts < job.maxAttempts && withinGrace) {
        const delayMinutes = retryBackoffMinutes(retryTier);
        await db
          .update(publishJobs)
          .set({
            status: "RETRY",
            nextRunAt: new Date(Date.now() + delayMinutes * 60 * 1000),
            lockedBy: null,
            lockedAt: null,
            resolvedCaption,
            resolvedTitle,
            resolvedTags,
            lastErrorCode: classified.errorCode,
            lastErrorMessage: safeMessage,
          })
          .where(eq(publishJobs.id, job.id));
        return;
      }
    }

    await db
      .update(publishJobs)
      .set({
        status: "FAILED",
        lockedBy: null,
        lockedAt: null,
        resolvedCaption,
        resolvedTitle,
        resolvedTags,
        lastErrorCode: classified.errorCode,
        lastErrorMessage: safeMessage,
      })
      .where(eq(publishJobs.id, job.id));

    await sendWebhookAlert(
      vault,
      workspace,
      {
        event: "JOB_FAILED",
        workspaceId: job.workspaceId,
        connectionId: job.connectionId,
        jobId: job.id,
        platform: job.platform,
        slotKey: job.slotKey,
        status: "FAILED",
        errorCode: classified.errorCode,
        errorMessage: safeMessage,
        actionHint: classified.actionHint,
        attempts: persistedAttempts,
        occurredAt: new Date().toISOString(),
      },
      fetchImpl,
      knownSecrets,
      logWebhookWarn
    );
  } finally {
    for (const stream of openStreams) {
      stream.destroy();
    }
    if (tempDir) {
      await fs
        .rm(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
        .catch(() => undefined);
    }
  }
}

export async function runWorkerTick(
  db: AutoUpDb,
  vault: CryptoVault,
  workerId: string,
  deps: WorkerDeps = {}
): Promise<number> {
  await recoverStaleLocks(db, deps.staleLockMinutes ?? DEFAULT_STALE_LOCK_MINUTES);
  const claimedJobs = await claimNextJobs(db, workerId, deps.batchSize ?? DEFAULT_BATCH_SIZE);
  // SQLite/libSQL UPDATE ... RETURNING * does not guarantee ORDER BY from the subquery.
  claimedJobs.sort((a, b) => a.nextRunAt.getTime() - b.nextRunAt.getTime());
  for (const job of claimedJobs) {
    await executeClaimedJob(db, vault, job, deps);
  }
  return claimedJobs.length;
}
