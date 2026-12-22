import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { generateKeyPairSync } from "node:crypto";
import { createClient, type Client } from "@libsql/client";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/libsql";
import { describe, expect, it, vi } from "vitest";
import { createCryptoVault } from "@autoup/core/crypto";
import {
  mediaAssets,
  platformConnections,
  publishJobs,
  publishLogs,
  SCHEMA_DDL_STATEMENTS,
  scheduleRules,
  trendSnapshots,
  users,
  workspaces,
  type AutoUpDb,
  type ConnectionRow,
  type PublishPlatform,
} from "@autoup/core/db";
import * as coreSchema from "@autoup/core/db";
import { PlatformApiError, type PlatformAdapter, type PublishContext } from "@autoup/core/adapters";
import { retryBackoffMinutes } from "@autoup/core/scheduler";
import { ensureFreshConnectionCredentials } from "../src/oauth.js";
import { executeClaimedJob, runWorkerTick } from "../src/runner.js";
import { loadWorkerConfig } from "../src/index.js";

const mockHeadObject = vi.fn();
const mockPresignGetUrl = vi.fn();
const mockGetPublicUrl = vi.fn();
let useMockR2 = false;

vi.mock("@autoup/core/media", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@autoup/core/media")>();
  return {
    ...actual,
    createR2Client: (cfg: Parameters<typeof actual.createR2Client>[0]) => {
      if (!useMockR2) {
        return actual.createR2Client(cfg);
      }
      return {
        presignPutUrl: vi.fn(),
        presignGetUrl: mockPresignGetUrl,
        getPublicUrl: mockGetPublicUrl,
        headObject: mockHeadObject,
      };
    },
  };
});

const TEST_MASTER_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

async function createTestDb(): Promise<{
  db: AutoUpDb;
  client: Client;
  close: () => Promise<void>;
}> {
  const client = createClient({ url: ":memory:" });
  for (const statement of SCHEMA_DDL_STATEMENTS) {
    await client.execute(statement);
  }
  const db = drizzle(client, { schema: coreSchema }) as AutoUpDb;
  return {
    db,
    client,
    close: async () => {
      client.close();
    },
  };
}

interface SeedOptions {
  dryRun?: boolean;
  platform?: PublishPlatform;
  authMode?: "oauth" | "byok_token" | "service_account";
  credentials?: Record<string, unknown>;
  byokAppConfig?: Record<string, unknown>;
  tokenExpiresAt?: Date | null;
  webhookUrl?: string;
  sourceType?: "gdrive" | "r2";
  sourceKey?: string;
  filename?: string;
  maxAttempts?: number;
  attempts?: number;
  graceMinutes?: number;
  maxHashtags?: number;
  lowercaseTagsOnly?: boolean;
  scheduledAt?: Date;
  nextRunAt?: Date;
}

async function seedJobFixture(db: AutoUpDb, opts: SeedOptions = {}) {
  const vault = createCryptoVault(TEST_MASTER_KEY);
  const platform = opts.platform ?? "instagram";
  const now = Date.now();

  const [user] = await db
    .insert(users)
    .values({ email: `worker-${Math.random().toString(36).slice(2)}@autoup.dev`, name: "Worker" })
    .returning();

  const [workspace] = await db
    .insert(workspaces)
    .values({
      ownerId: user.id,
      name: "AutoUP Test",
      slug: `ws-${Math.random().toString(36).slice(2)}`,
      timezone: "Asia/Kolkata",
      dryRun: opts.dryRun ?? true,
      webhookUrlEncrypted: opts.webhookUrl ? vault.encryptJson(opts.webhookUrl) : null,
    })
    .returning();

  const [connection] = await db
    .insert(platformConnections)
    .values({
      workspaceId: workspace.id,
      platform,
      authMode: opts.authMode ?? "byok_token",
      status: "CONNECTED",
      accountLabel: `@test_${platform}`,
      externalAccountId: platform === "instagram" ? "ig_12345" : platform === "facebook" ? "fb_12345" : "yt_12345",
      credentialsEncrypted: vault.encryptJson(
        opts.credentials ?? {
          accessToken: "secret-access-token-xyz",
          igUserId: "ig_12345",
          pageId: "fb_12345",
        }
      ),
      byokAppConfigEncrypted: opts.byokAppConfig ? vault.encryptJson(opts.byokAppConfig) : null,
      tokenExpiresAt: opts.tokenExpiresAt ?? null,
    })
    .returning();

  const [rule] = await db
    .insert(scheduleRules)
    .values({
      workspaceId: workspace.id,
      name: "Default Rule",
      slotsJson: ["12:30", "20:30"],
      platformsJson: ["instagram", "youtube", "facebook"],
      maxHashtags: opts.maxHashtags ?? 5,
      lowercaseTagsOnly: opts.lowercaseTagsOnly ?? true,
      graceMinutes: opts.graceMinutes ?? 180,
      active: true,
    })
    .returning();

  const [asset] = await db
    .insert(mediaAssets)
    .values({
      workspaceId: workspace.id,
      sourceType: opts.sourceType ?? "gdrive",
      sourceKey: opts.sourceKey ?? "drv_file_001",
      filename: opts.filename ?? "001_porsche_gt3_sunset.mp4",
      sortOrder: 1,
      bytesSize: 1024,
      mimeType: "video/mp4",
      title: "Porsche GT3 Sunset Drive",
      description: "Golden hour canyon clip",
      tagsCsv: "Porsche,GT3,Supercars",
      featuredSubjects: "Porsche GT3",
      category: "Automotive",
    })
    .returning();

  const scheduledAt = opts.scheduledAt ?? new Date(now - 60_000);
  const [job] = await db
    .insert(publishJobs)
    .values({
      workspaceId: workspace.id,
      assetId: asset.id,
      connectionId: connection.id,
      platform,
      slotKey: `2026-12-22 12:30-${Math.random().toString(36).slice(2, 6)}`,
      scheduledAt,
      nextRunAt: opts.nextRunAt ?? new Date(now - 10_000),
      status: "QUEUED",
      attempts: opts.attempts ?? 0,
      maxAttempts: opts.maxAttempts ?? 3,
    })
    .returning();

  return { vault, user, workspace, connection, rule, asset, job };
}

describe("@autoup/worker", () => {
  it("claims a due dry-run job, resolves Viral SEO, publishes via DryRunAdapter, and persists publish_logs", async () => {
    const { db, close } = await createTestDb();
    try {
      const { vault, workspace, job } = await seedJobFixture(db, {
        dryRun: true,
        platform: "instagram",
      });

      await db.insert(trendSnapshots).values({
        workspaceId: workspace.id,
        platform: "instagram",
        seedTagsJson: ["reels", "cars"],
        rankedTagsJson: [
          { tag: "supercars", score: 5000 },
          { tag: "reels", score: 4200 },
        ],
        samplePostsAnalyzed: 12,
        fetchedAt: new Date(),
        expiresAt: new Date(Date.now() + 6 * 60 * 60 * 1000),
      });

      const processed = await runWorkerTick(db, vault, "worker-test-1", {});
      expect(processed).toBe(1);

      const [updated] = await db.select().from(publishJobs).where(eq(publishJobs.id, job.id));
      expect(updated.status).toBe("PUBLISHED");
      expect(updated.attempts).toBe(1);
      expect(updated.lockedBy).toBeNull();
      expect(updated.lockedAt).toBeNull();
      expect(updated.publishedExternalId).toBe(`dryrun_instagram_${job.id}`);
      expect(updated.publishedPermalink).toContain(`dryrun_instagram_${job.id}`);
      expect(updated.publishedAt).toBeInstanceOf(Date);
      expect(updated.resolvedCaption).toBeTruthy();
      expect(updated.resolvedTitle).toBeTruthy();
      expect(updated.resolvedTags).toBeTruthy();

      const hashtags = updated.resolvedCaption!.match(/#\S+/g) ?? [];
      expect(hashtags).toHaveLength(5);
      for (const tag of hashtags) {
        expect(tag).toBe(tag.toLowerCase());
      }

      const logs = await db.select().from(publishLogs).where(eq(publishLogs.jobId, job.id));
      expect(logs.length).toBeGreaterThanOrEqual(2);
      expect(logs.some((l) => l.step === "seo")).toBe(true);
      expect(logs.some((l) => l.step === "publish" && l.level === "INFO")).toBe(true);
    } finally {
      await close();
    }
  });

  it("pauses job and connection on Meta 5258005 checkpoint, sends webhook once, and skips paused connection on next tick", async () => {
    const { db, close } = await createTestDb();
    try {
      const webhookUrl = "https://hooks.autoup.dev/alert/secret-hook";
      const { vault, workspace, connection, asset, job: job1 } = await seedJobFixture(db, {
        dryRun: true,
        platform: "instagram",
        webhookUrl,
      });

      const [job2] = await db
        .insert(publishJobs)
        .values({
          workspaceId: workspace.id,
          assetId: asset.id,
          connectionId: connection.id,
          platform: "instagram",
          slotKey: "2026-12-22 20:30-second",
          scheduledAt: new Date(Date.now() - 30_000),
          nextRunAt: new Date(Date.now() - 5_000),
          status: "QUEUED",
          attempts: 0,
          maxAttempts: 3,
        })
        .returning();

      const webhookCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
      const mockFetch: typeof fetch = vi.fn(async (input, init) => {
        webhookCalls.push({
          url: String(input),
          body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
        });
        return new Response("ok", { status: 200 });
      });

      const adapterCalls = vi.fn(async () => {
        throw new PlatformApiError({
          status: 400,
          code: 190,
          error_subcode: 5258005,
          type: "OAuthException",
          message: "Security checkpoint required for account access",
        });
      });

      const fakeAdapter = (): PlatformAdapter => ({
        platform: "instagram",
        publish: adapterCalls,
      });

      const firstTickCount = await runWorkerTick(db, vault, "worker-meta-test", {
        batchSize: 5,
        fetchImpl: mockFetch,
        adapterFactory: fakeAdapter,
      });
      expect(firstTickCount).toBe(2);
      // Second job in the same batch must NOT hit Meta or fire a second webhook once job1 paused the connection.
      expect(adapterCalls).toHaveBeenCalledTimes(1);
      expect(webhookCalls).toHaveLength(1);
      expect(webhookCalls[0].url).toBe(webhookUrl);
      expect(webhookCalls[0].body.errorCode).toBe("META_SECURITY_CHECKPOINT_5258005");
      expect(webhookCalls[0].body.status).toBe("NEEDS_ACTION");
      expect(webhookCalls[0].body.jobId).toBe(job1.id);

      const [updatedJob1] = await db.select().from(publishJobs).where(eq(publishJobs.id, job1.id));
      expect(updatedJob1.status).toBe("NEEDS_ACTION");
      expect(updatedJob1.lastErrorCode).toBe("META_SECURITY_CHECKPOINT_5258005");
      expect(updatedJob1.lockedBy).toBeNull();

      const [updatedJob2] = await db.select().from(publishJobs).where(eq(publishJobs.id, job2.id));
      expect(updatedJob2.status).toBe("NEEDS_ACTION");
      // Skipped same-batch job must NOT burn an attempt.
      expect(updatedJob2.attempts).toBe(0);

      const [updatedConn] = await db
        .select()
        .from(platformConnections)
        .where(eq(platformConnections.id, connection.id));
      expect(updatedConn.status).toBe("NEEDS_ACTION");
      expect(updatedConn.lastError).toContain("5258005");

      // Queue another job on the paused connection and confirm a second tick does NOT claim it.
      const [job3] = await db
        .insert(publishJobs)
        .values({
          workspaceId: workspace.id,
          assetId: asset.id,
          connectionId: connection.id,
          platform: "instagram",
          slotKey: "2026-12-23 12:30-third",
          scheduledAt: new Date(Date.now() - 5_000),
          nextRunAt: new Date(Date.now() - 5_000),
          status: "QUEUED",
          attempts: 0,
          maxAttempts: 3,
        })
        .returning();

      const secondTickCount = await runWorkerTick(db, vault, "worker-meta-test", {
        batchSize: 5,
        fetchImpl: mockFetch,
        adapterFactory: fakeAdapter,
      });
      expect(secondTickCount).toBe(0);
      expect(webhookCalls).toHaveLength(1);
      expect(adapterCalls).toHaveBeenCalledTimes(1);

      const [untouchedJob3] = await db.select().from(publishJobs).where(eq(publishJobs.id, job3.id));
      expect(untouchedJob3.status).toBe("QUEUED");
    } finally {
      await close();
    }
  });

  it("retries transient error 2207077 with backoff and transitions to FAILED once attempts reach maxAttempts", async () => {
    const { db, close } = await createTestDb();
    try {
      const webhookUrl = "https://hooks.autoup.dev/fail-alert";
      const { vault, job } = await seedJobFixture(db, {
        dryRun: true,
        platform: "instagram",
        maxAttempts: 2,
        graceMinutes: 180,
        webhookUrl,
      });

      const webhookCalls: Record<string, unknown>[] = [];
      const mockFetch: typeof fetch = vi.fn(async (_input, init) => {
        webhookCalls.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        return new Response("ok", { status: 200 });
      });

      const transientAdapter = (): PlatformAdapter => ({
        platform: "instagram",
        publish: async () => {
          throw new PlatformApiError({
            status: 400,
            code: 2207077,
            message: "Transient media fetch error 2207077",
          });
        },
      });

      const beforeFirst = Date.now();
      const c1 = await runWorkerTick(db, vault, "worker-retry", {
        fetchImpl: mockFetch,
        adapterFactory: transientAdapter,
      });
      expect(c1).toBe(1);

      const [afterFirst] = await db.select().from(publishJobs).where(eq(publishJobs.id, job.id));
      expect(afterFirst.status).toBe("RETRY");
      expect(afterFirst.attempts).toBe(1);
      expect(afterFirst.lockedBy).toBeNull();
      expect(afterFirst.lastErrorCode).toBe("META_MEDIA_2207077");
      const expectedDelayMs = retryBackoffMinutes(0) * 60_000;
      const actualDelayMs = afterFirst.nextRunAt.getTime() - beforeFirst;
      expect(expectedDelayMs).toBe(2 * 60_000);
      expect(actualDelayMs).toBeGreaterThanOrEqual(expectedDelayMs - 5_000);
      expect(actualDelayMs).toBeLessThanOrEqual(expectedDelayMs + 10_000);
      expect(webhookCalls).toHaveLength(0);

      // Move nextRunAt into the past so second attempt runs immediately.
      await db
        .update(publishJobs)
        .set({ nextRunAt: new Date(Date.now() - 1_000) })
        .where(eq(publishJobs.id, job.id));

      const c2 = await runWorkerTick(db, vault, "worker-retry", {
        fetchImpl: mockFetch,
        adapterFactory: transientAdapter,
      });
      expect(c2).toBe(1);

      const [afterSecond] = await db.select().from(publishJobs).where(eq(publishJobs.id, job.id));
      expect(afterSecond.status).toBe("FAILED");
      expect(afterSecond.attempts).toBe(2);
      expect(afterSecond.lockedBy).toBeNull();
      expect(webhookCalls).toHaveLength(1);
      expect(webhookCalls[0].status).toBe("FAILED");
    } finally {
      await close();
    }
  });

  it("reschedules YouTube uploadLimitExceeded ~24h ahead", async () => {
    const { db, close } = await createTestDb();
    try {
      const { vault, job } = await seedJobFixture(db, {
        dryRun: true,
        platform: "youtube",
      });

      const ytQuotaAdapter = (): PlatformAdapter => ({
        platform: "youtube",
        publish: async () => {
          throw new PlatformApiError({
            status: 400,
            reason: "uploadLimitExceeded",
            message: "The user has exceeded the number of videos they may upload.",
          });
        },
      });

      const before = Date.now();
      const processed = await runWorkerTick(db, vault, "worker-yt", {
        adapterFactory: ytQuotaAdapter,
      });
      expect(processed).toBe(1);

      const [updated] = await db.select().from(publishJobs).where(eq(publishJobs.id, job.id));
      expect(updated.status).toBe("RETRY");
      expect(updated.attempts).toBe(0);
      expect(updated.lastErrorCode).toBe("YT_UPLOAD_LIMIT_EXCEEDED");
      expect(updated.lockedBy).toBeNull();
      const delayMinutes = (updated.nextRunAt.getTime() - before) / 60_000;
      expect(delayMinutes).toBeGreaterThanOrEqual(1439);
      expect(delayMinutes).toBeLessThanOrEqual(1442);
    } finally {
      await close();
    }
  });

  it("refreshes near-expiry Google OAuth tokens and persists encrypted credentials and tokenExpiresAt", async () => {
    const { db, close } = await createTestDb();
    try {
      const soonExpiry = new Date(Date.now() + 5 * 60 * 1000);
      const { vault, connection } = await seedJobFixture(db, {
        platform: "youtube",
        authMode: "oauth",
        credentials: {
          accessToken: "old-google-access",
          refreshToken: "google-refresh-secret",
        },
        byokAppConfig: {
          clientId: "byok-client-id",
          clientSecret: "byok-client-secret",
        },
        tokenExpiresAt: soonExpiry,
      });

      let capturedUrl = "";
      let capturedBody = "";
      const mockFetch: typeof fetch = vi.fn(async (input, init) => {
        capturedUrl = String(input);
        capturedBody = String(init?.body ?? "");
        return new Response(
          JSON.stringify({
            access_token: "new-google-access-token",
            expires_in: 3600,
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      });

      const before = Date.now();
      const fresh = await ensureFreshConnectionCredentials(
        db,
        vault,
        connection,
        {
          googleClientId: "env-client-id",
          googleClientSecret: "env-client-secret",
        },
        mockFetch
      );

      expect(capturedUrl).toBe("https://oauth2.googleapis.com/token");
      const params = new URLSearchParams(capturedBody);
      expect(params.get("grant_type")).toBe("refresh_token");
      expect(params.get("refresh_token")).toBe("google-refresh-secret");
      expect(params.get("client_id")).toBe("byok-client-id");
      expect(params.get("client_secret")).toBe("byok-client-secret");

      expect(fresh.refreshed).toBe(true);
      expect(fresh.accessToken).toBe("new-google-access-token");

      const [reloaded] = await db
        .select()
        .from(platformConnections)
        .where(eq(platformConnections.id, connection.id));
      expect(reloaded.tokenExpiresAt).toBeInstanceOf(Date);
      const ttlSeconds = (reloaded.tokenExpiresAt!.getTime() - before) / 1000;
      expect(ttlSeconds).toBeGreaterThanOrEqual(3590);
      expect(ttlSeconds).toBeLessThanOrEqual(3610);

      const decrypted = vault.decryptJson<Record<string, unknown>>(reloaded.credentialsEncrypted);
      expect(decrypted.accessToken).toBe("new-google-access-token");
      expect(decrypted.refreshToken).toBe("google-refresh-secret");
      expect(reloaded.credentialsEncrypted).not.toContain("new-google-access-token");
    } finally {
      await close();
    }
  });

  it("exchanges near-expiry Meta OAuth tokens (< 7d), handles service_account, and redacts refresh secrets", async () => {
    const { db, close } = await createTestDb();
    try {
      const fiveDaysFromNow = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000);
      const { vault, workspace, connection } = await seedJobFixture(db, {
        platform: "instagram",
        authMode: "oauth",
        credentials: {
          accessToken: "short-meta-token-secret",
          igUserId: "ig_999",
        },
        tokenExpiresAt: fiveDaysFromNow,
      });

      const metaFetch: typeof fetch = vi.fn(async (input) => {
        const url = new URL(String(input));
        expect(url.pathname).toContain("/oauth/access_token");
        expect(url.searchParams.get("grant_type")).toBe("fb_exchange_token");
        expect(url.searchParams.get("client_id")).toBe("meta-app-id");
        expect(url.searchParams.get("client_secret")).toBe("meta-app-secret");
        expect(url.searchParams.get("fb_exchange_token")).toBe("short-meta-token-secret");
        return new Response(
          JSON.stringify({
            access_token: "long-meta-token-secret",
            expires_in: 5_184_000,
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      });

      const freshMeta = await ensureFreshConnectionCredentials(
        db,
        vault,
        connection,
        { metaAppId: "meta-app-id", metaAppSecret: "meta-app-secret" },
        metaFetch
      );
      expect(freshMeta.refreshed).toBe(true);
      expect(freshMeta.accessToken).toBe("long-meta-token-secret");

      const [reloadedMeta] = await db
        .select()
        .from(platformConnections)
        .where(eq(platformConnections.id, connection.id));
      const decryptedMeta = vault.decryptJson<Record<string, unknown>>(reloadedMeta.credentialsEncrypted);
      expect(decryptedMeta.accessToken).toBe("long-meta-token-secret");

      // Redacts secrets when Google refresh fails.
      const [badGoogle] = await db
        .insert(platformConnections)
        .values({
          workspaceId: workspace.id,
          platform: "youtube",
          authMode: "oauth",
          status: "CONNECTED",
          accountLabel: "Bad YT",
          externalAccountId: "yt_bad",
          credentialsEncrypted: vault.encryptJson({
            accessToken: "old-tok",
            refreshToken: "ultra-secret-refresh-token",
          }),
          tokenExpiresAt: new Date(Date.now() - 1000),
        })
        .returning();

      const failingFetch: typeof fetch = vi.fn(async () =>
        new Response(
          JSON.stringify({
            error: "invalid_grant",
            error_description: "Token ultra-secret-refresh-token revoked for env-secret-xyz",
          }),
          { status: 400, headers: { "content-type": "application/json" } }
        )
      );

      let caughtError: unknown;
      try {
        await ensureFreshConnectionCredentials(
          db,
          vault,
          badGoogle,
          { googleClientId: "env-id", googleClientSecret: "env-secret-xyz" },
          failingFetch
        );
      } catch (err) {
        caughtError = err;
      }
      expect(caughtError).toBeInstanceOf(Error);
      const errMsg = (caughtError as Error).message;
      expect(errMsg).not.toContain("ultra-secret-refresh-token");
      expect(errMsg).not.toContain("env-secret-xyz");
      expect(errMsg).toContain("invalid_grant");

      // Handles service_account connections without overwriting the stored SA JSON.
      const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
      const saPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
      const [saConn] = await db
        .insert(platformConnections)
        .values({
          workspaceId: workspace.id,
          platform: "gdrive",
          authMode: "service_account",
          status: "CONNECTED",
          accountLabel: "Drive SA",
          externalAccountId: "sa@example.iam.gserviceaccount.com",
          credentialsEncrypted: vault.encryptJson({
            client_email: "sa@example.iam.gserviceaccount.com",
            private_key: saPem,
          }),
        })
        .returning();

      const saFetch: typeof fetch = vi.fn(async () =>
        new Response(JSON.stringify({ access_token: "sa-access-token" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      );

      const freshSa = await ensureFreshConnectionCredentials(
        db,
        vault,
        saConn as ConnectionRow,
        {},
        saFetch
      );
      expect(freshSa.refreshed).toBe(true);
      expect(freshSa.accessToken).toBe("sa-access-token");

      const [saAfter] = await db
        .select()
        .from(platformConnections)
        .where(eq(platformConnections.id, saConn.id));
      expect(saAfter.credentialsEncrypted).toBe(saConn.credentialsEncrypted);
    } finally {
      await close();
    }
  });

  it("refreshes live IG trends with 6h cache, falls back on non-fatal trend errors, and cleans up Drive temp dir", async () => {
    const { db, close } = await createTestDb();
    try {
      const { vault, workspace, job } = await seedJobFixture(db, {
        dryRun: false,
        platform: "instagram",
        authMode: "byok_token",
        sourceType: "gdrive",
        sourceKey: "drv_media_999",
        credentials: {
          accessToken: "ig-live-token",
          igUserId: "ig_live_1",
        },
      });

      await db.insert(platformConnections).values({
        workspaceId: workspace.id,
        platform: "gdrive",
        authMode: "byok_token",
        status: "CONNECTED",
        accountLabel: "Drive",
        externalAccountId: "drv_1",
        credentialsEncrypted: vault.encryptJson({
          accessToken: "drive-live-token",
        }),
      });

      const beforeDirs = new Set(
        (await fs.readdir(os.tmpdir())).filter((name) => name.startsWith("autoup-job-"))
      );

      const mockFetch: typeof fetch = vi.fn(async (input) => {
        const url = String(input);
        if (url.includes("/ig_hashtag_search")) {
          return new Response(JSON.stringify({ data: [{ id: "tag_1" }] }), { status: 200 });
        }
        if (url.includes("/top_media")) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  like_count: 1000,
                  comments_count: 50,
                  media_type: "VIDEO",
                  caption: "Fast car #trackday #supercars",
                },
              ],
            }),
            { status: 200 }
          );
        }
        if (url.includes("googleapis.com/drive/v3/files/")) {
          return new Response(new Uint8Array([1, 2, 3, 4, 5]), {
            status: 200,
            headers: { "content-type": "video/mp4" },
          });
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
      });

      let receivedBytes = 0;
      const streamingAdapter = (): PlatformAdapter => ({
        platform: "instagram",
        publish: async (ctx: PublishContext) => {
          const body = await ctx.media.getBody();
          if (body instanceof ReadableStream) {
            const reader = body.getReader();
            while (true) {
              const { value, done } = await reader.read();
              if (done) break;
              receivedBytes += value.byteLength;
            }
          } else {
            receivedBytes += body.byteLength;
          }
          return {
            externalId: "ig_live_post_1",
            permalink: "https://instagram.com/reel/abc/",
            simulated: false,
          };
        },
      });

      await executeClaimedJob(db, vault, job, {
        fetchImpl: mockFetch,
        adapterFactory: streamingAdapter,
      });

      expect(receivedBytes).toBe(5);
      const afterDirs = (await fs.readdir(os.tmpdir())).filter(
        (name) => name.startsWith("autoup-job-") && !beforeDirs.has(name)
      );
      expect(afterDirs).toHaveLength(0);

      const snapshots = await db
        .select()
        .from(trendSnapshots)
        .where(eq(trendSnapshots.workspaceId, workspace.id));
      expect(snapshots).toHaveLength(1);
      expect(snapshots[0].rankedTagsJson.some((t) => t.tag === "trackday")).toBe(true);
      const ttlHours = (snapshots[0].expiresAt.getTime() - snapshots[0].fetchedAt.getTime()) / 3_600_000;
      expect(ttlHours).toBeGreaterThanOrEqual(5.9);
      expect(ttlHours).toBeLessThanOrEqual(6.1);

      const [updated] = await db.select().from(publishJobs).where(eq(publishJobs.id, job.id));
      expect(updated.status).toBe("PUBLISHED");
      expect(updated.publishedExternalId).toBe("ig_live_post_1");
      expect(path.basename(updated.publishedPermalink!)).toBe("abc");
    } finally {
      await close();
    }
  });

  it("falls back to stale IG trend snapshot on non-fatal trend fetch error and surfaces fatal 190/5258005 trend errors", async () => {
    const { db, close } = await createTestDb();
    try {
      const { vault, workspace, connection, job } = await seedJobFixture(db, {
        dryRun: false,
        platform: "instagram",
        authMode: "byok_token",
        sourceType: "gdrive",
        sourceKey: "drv_fallback_1",
        credentials: {
          accessToken: "ig-fallback-token",
          igUserId: "ig_fb_1",
        },
      });

      await db.insert(platformConnections).values({
        workspaceId: workspace.id,
        platform: "gdrive",
        authMode: "byok_token",
        status: "CONNECTED",
        accountLabel: "Drive",
        externalAccountId: "drv_fb",
        credentialsEncrypted: vault.encryptJson({ accessToken: "drive-tok" }),
      });

      await db.insert(trendSnapshots).values({
        workspaceId: workspace.id,
        platform: "instagram",
        seedTagsJson: ["reels"],
        rankedTagsJson: [{ tag: "stalefallbacktag", score: 9000 }],
        samplePostsAnalyzed: 4,
        fetchedAt: new Date(Date.now() - 8 * 60 * 60 * 1000),
        expiresAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
      });

      const nonFatalFetch: typeof fetch = vi.fn(async (input) => {
        const url = String(input);
        if (url.includes("/ig_hashtag_search")) {
          throw new Error("Transient DNS failure");
        }
        if (url.includes("googleapis.com/drive/v3/files/")) {
          return new Response(new Uint8Array([9, 8, 7]), {
            status: 200,
            headers: { "content-type": "video/mp4" },
          });
        }
        throw new Error(`Unexpected URL: ${url}`);
      });

      let capturedCaption = "";
      await executeClaimedJob(db, vault, job, {
        fetchImpl: nonFatalFetch,
        adapterFactory: () => ({
          platform: "instagram",
          publish: async (ctx) => {
            capturedCaption = ctx.caption;
            return {
              externalId: "ig_fb_ok",
              permalink: "https://instagram.com/reel/fb/",
              simulated: false,
            };
          },
        }),
      });

      expect(capturedCaption).toContain("#stalefallbacktag");
      const [publishedJob] = await db.select().from(publishJobs).where(eq(publishJobs.id, job.id));
      expect(publishedJob.status).toBe("PUBLISHED");

      // Fatal 190 error during trend refresh must pause both job and connection.
      const { asset } = await seedJobFixture(db, { dryRun: false, platform: "instagram" });
      const [job2] = await db
        .insert(publishJobs)
        .values({
          workspaceId: workspace.id,
          assetId: asset.id,
          connectionId: connection.id,
          platform: "instagram",
          slotKey: "2026-12-23 12:30-fatal-trend",
          scheduledAt: new Date(Date.now() - 5_000),
          nextRunAt: new Date(Date.now() - 5_000),
          status: "QUEUED",
          attempts: 0,
          maxAttempts: 3,
        })
        .returning();

      const fatalTrendFetch: typeof fetch = vi.fn(async (input) => {
        const url = String(input);
        if (url.includes("/ig_hashtag_search")) {
          return new Response(
            JSON.stringify({ error: { code: 190, error_subcode: 5258005, message: "Checkpoint" } }),
            { status: 400 }
          );
        }
        throw new Error(`Unexpected URL: ${url}`);
      });

      await executeClaimedJob(db, vault, job2, {
        fetchImpl: fatalTrendFetch,
      });

      const [pausedJob] = await db.select().from(publishJobs).where(eq(publishJobs.id, job2.id));
      expect(pausedJob.status).toBe("NEEDS_ACTION");
      const [pausedConn] = await db
        .select()
        .from(platformConnections)
        .where(eq(platformConnections.id, connection.id));
      expect(pausedConn.status).toBe("NEEDS_ACTION");
    } finally {
      await close();
    }
  });

  it("pauses only the Drive connection on Drive invalid_grant and cleans up temp dir on adapter failure", async () => {
    const { db, close } = await createTestDb();
    try {
      const { vault, workspace, connection: igConn, job } = await seedJobFixture(db, {
        dryRun: false,
        platform: "instagram",
        authMode: "byok_token",
        sourceType: "gdrive",
        sourceKey: "drv_cleanup_1",
        credentials: {
          accessToken: "ig-ok-token",
          igUserId: "ig_ok_1",
        },
      });

      await db.insert(trendSnapshots).values({
        workspaceId: workspace.id,
        platform: "instagram",
        seedTagsJson: ["reels"],
        rankedTagsJson: [{ tag: "reels", score: 1000 }],
        samplePostsAnalyzed: 1,
        fetchedAt: new Date(),
        expiresAt: new Date(Date.now() + 6 * 60 * 60 * 1000),
      });

      const [driveConn] = await db
        .insert(platformConnections)
        .values({
          workspaceId: workspace.id,
          platform: "gdrive",
          authMode: "oauth",
          status: "CONNECTED",
          accountLabel: "Drive OAuth",
          externalAccountId: "drv_oauth_1",
          credentialsEncrypted: vault.encryptJson({
            accessToken: "old-drive-tok",
            refreshToken: "bad-drive-refresh",
          }),
          tokenExpiresAt: new Date(Date.now() - 10_000),
        })
        .returning();

      await executeClaimedJob(db, vault, job, {
        oauthEnv: { googleClientId: "g-id", googleClientSecret: "g-sec" },
        fetchImpl: vi.fn(async () =>
          new Response(JSON.stringify({ error: "invalid_grant", error_description: "Revoked" }), {
            status: 400,
          })
        ),
      });

      const [driveAfter] = await db
        .select()
        .from(platformConnections)
        .where(eq(platformConnections.id, driveConn.id));
      expect(driveAfter.status).toBe("NEEDS_ACTION");
      const [igAfter] = await db
        .select()
        .from(platformConnections)
        .where(eq(platformConnections.id, igConn.id));
      expect(igAfter.status).toBe("CONNECTED");

      // Re-use a connected Drive source and verify temp dir is removed when adapter throws.
      await db
        .update(platformConnections)
        .set({
          status: "CONNECTED",
          authMode: "byok_token",
          credentialsEncrypted: vault.encryptJson({ accessToken: "good-drive-tok" }),
        })
        .where(eq(platformConnections.id, driveConn.id));

      const beforeDirs = new Set(
        (await fs.readdir(os.tmpdir())).filter((name) => name.startsWith("autoup-job-"))
      );

      await executeClaimedJob(db, vault, job, {
        fetchImpl: vi.fn(async () =>
          new Response(new Uint8Array([1, 2, 3]), {
            status: 200,
            headers: { "content-type": "video/mp4" },
          })
        ),
        adapterFactory: () => ({
          platform: "instagram",
          publish: async () => {
            throw new PlatformApiError({ status: 422, message: "Bad aspect ratio" });
          },
        }),
      });

      const afterDirs = (await fs.readdir(os.tmpdir())).filter(
        (name) => name.startsWith("autoup-job-") && !beforeDirs.has(name)
      );
      expect(afterDirs).toHaveLength(0);

      const [failedJob] = await db.select().from(publishJobs).where(eq(publishJobs.id, job.id));
      expect(failedJob.status).toBe("FAILED");
    } finally {
      await close();
    }
  });

  it("validates required worker env vars and supports --once with 15s default pollMs", () => {
    expect(() => loadWorkerConfig({}, [])).toThrow("TURSO_DATABASE_URL (or DATABASE_URL) is required");
    expect(() => loadWorkerConfig({ TURSO_DATABASE_URL: "file:./autoup.db" }, [])).toThrow(
      "AUTOUP_MASTER_KEY is required"
    );

    const cfg = loadWorkerConfig(
      {
        TURSO_DATABASE_URL: "libsql://autoup-test.turso.io",
        TURSO_AUTH_TOKEN: "turso-secret-token",
        AUTOUP_MASTER_KEY: TEST_MASTER_KEY,
      },
      ["--once"]
    );
    expect(cfg.databaseUrl).toBe("libsql://autoup-test.turso.io");
    expect(cfg.databaseAuthToken).toBe("turso-secret-token");
    expect(cfg.pollMs).toBe(15_000);
    expect(cfg.once).toBe(true);
    expect(cfg.deps.batchSize).toBe(5);
    expect(cfg.deps.staleLockMinutes).toBe(15);

    const fallbackCfg = loadWorkerConfig(
      {
        DATABASE_URL: "file:./fallback.db",
        AUTOUP_MASTER_KEY: TEST_MASTER_KEY,
      },
      []
    );
    expect(fallbackCfg.databaseUrl).toBe("file:./fallback.db");
    expect(fallbackCfg.databaseAuthToken).toBeUndefined();
    expect(fallbackCfg.once).toBe(false);
  });

  it("pauses only Drive on HTTP 401 download error and skips jobs cleanly when Drive is NEEDS_ACTION", async () => {
    const { db, close } = await createTestDb();
    try {
      const webhookUrl = "https://hooks.autoup.dev/drive-401-hook";
      const { vault, workspace, connection: igConn, asset, job } = await seedJobFixture(db, {
        dryRun: false,
        platform: "instagram",
        authMode: "byok_token",
        sourceType: "gdrive",
        sourceKey: "drv_401_file",
        webhookUrl,
        credentials: {
          accessToken: "ig-healthy-token",
          igUserId: "ig_healthy_1",
        },
      });

      const [driveConn] = await db
        .insert(platformConnections)
        .values({
          workspaceId: workspace.id,
          platform: "gdrive",
          authMode: "byok_token",
          status: "CONNECTED",
          accountLabel: "Drive Token",
          externalAccountId: "drv_401_conn",
          credentialsEncrypted: vault.encryptJson({ accessToken: "expired-drive-tok" }),
        })
        .returning();

      await db.insert(trendSnapshots).values({
        workspaceId: workspace.id,
        platform: "instagram",
        seedTagsJson: ["reels"],
        rankedTagsJson: [{ tag: "reels", score: 1000 }],
        samplePostsAnalyzed: 1,
        fetchedAt: new Date(),
        expiresAt: new Date(Date.now() + 6 * 60 * 60 * 1000),
      });

      const webhookCalls: Record<string, unknown>[] = [];
      const mockFetch: typeof fetch = vi.fn(async (input, init) => {
        const url = String(input);
        if (url === webhookUrl) {
          webhookCalls.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
          return new Response("ok", { status: 200 });
        }
        if (url.includes("googleapis.com/drive/v3/files/")) {
          return new Response("Unauthorized", { status: 401 });
        }
        throw new Error(`Unexpected URL: ${url}`);
      });

      await executeClaimedJob(db, vault, job, { fetchImpl: mockFetch });

      const [driveAfter] = await db
        .select()
        .from(platformConnections)
        .where(eq(platformConnections.id, driveConn.id));
      expect(driveAfter.status).toBe("NEEDS_ACTION");

      const [igAfter] = await db
        .select()
        .from(platformConnections)
        .where(eq(platformConnections.id, igConn.id));
      expect(igAfter.status).toBe("CONNECTED");

      const [jobAfter] = await db.select().from(publishJobs).where(eq(publishJobs.id, job.id));
      expect(jobAfter.status).toBe("NEEDS_ACTION");
      expect(jobAfter.lastErrorCode).toBe("HTTP_401");
      expect(webhookCalls).toHaveLength(1);
      expect(webhookCalls[0].connectionId).toBe(driveConn.id);

      // Next job with Drive already NEEDS_ACTION must transition to NEEDS_ACTION without FAILED/JOB_FAILED webhook.
      const [job2] = await db
        .insert(publishJobs)
        .values({
          workspaceId: workspace.id,
          assetId: asset.id,
          connectionId: igConn.id,
          platform: "instagram",
          slotKey: "2026-12-23 20:30-drive-paused",
          scheduledAt: new Date(Date.now() - 5_000),
          nextRunAt: new Date(Date.now() - 5_000),
          status: "QUEUED",
          attempts: 0,
          maxAttempts: 3,
        })
        .returning();

      await executeClaimedJob(db, vault, job2, { fetchImpl: mockFetch });

      const [job2After] = await db.select().from(publishJobs).where(eq(publishJobs.id, job2.id));
      expect(job2After.status).toBe("NEEDS_ACTION");
      expect(job2After.lastErrorCode).toBe("DRIVE_CONNECTION_PAUSED");
      expect(webhookCalls).toHaveLength(1);
    } finally {
      await close();
    }
  });

  it("resolves R2 bytesSize via headObject and redacts R2 credentials and presigned URLs from error logs", async () => {
    const { db, close } = await createTestDb();
    useMockR2 = true;
    try {
      const { vault, asset, job } = await seedJobFixture(db, {
        dryRun: false,
        platform: "instagram",
        authMode: "byok_token",
        sourceType: "r2",
        sourceKey: "clips/r2_null_size.mp4",
        credentials: {
          accessToken: "ig-r2-tok",
          igUserId: "ig_r2_1",
        },
      });
      await db.update(mediaAssets).set({ bytesSize: null }).where(eq(mediaAssets.id, asset.id));

      const secretAccessKeyId = "R2_KEY_SECRET_ABC123";
      const secretKey = "R2_SECRET_XYZ987654";
      const presignedUrl =
        "https://acct.r2.cloudflarestorage.com/autoup-media/clips/r2_null_size.mp4?X-Amz-Signature=deadbeefsecret";

      mockHeadObject.mockResolvedValueOnce({ bytesSize: 42_000, contentType: "video/mp4" });
      mockPresignGetUrl.mockResolvedValueOnce(presignedUrl);
      mockGetPublicUrl.mockReturnValueOnce(null);

      let seenBytesSize = -1;
      await executeClaimedJob(db, vault, job, {
        r2Config: {
          endpoint: "https://acct.r2.cloudflarestorage.com",
          bucket: "autoup-media",
          accessKeyId: secretAccessKeyId,
          secretAccessKey: secretKey,
        },
        fetchImpl: vi.fn(async (input) => {
          const url = String(input);
          if (url.includes("/ig_hashtag_search") || url.includes("/top_media")) {
            return new Response(JSON.stringify({ data: [] }), { status: 200 });
          }
          throw new Error(`Unexpected URL: ${url}`);
        }),
        adapterFactory: () => ({
          platform: "instagram",
          publish: async (ctx) => {
            seenBytesSize = ctx.media.bytesSize;
            throw new PlatformApiError({
              status: 422,
              message: `Upload failed using ${secretAccessKeyId} ${secretKey} ${presignedUrl}`,
            });
          },
        }),
      });

      expect(mockHeadObject).toHaveBeenCalledWith("clips/r2_null_size.mp4");
      expect(seenBytesSize).toBe(42_000);

      const [failedJob] = await db.select().from(publishJobs).where(eq(publishJobs.id, job.id));
      expect(failedJob.status).toBe("FAILED");
      expect(failedJob.lastErrorMessage).not.toContain(secretAccessKeyId);
      expect(failedJob.lastErrorMessage).not.toContain(secretKey);
      expect(failedJob.lastErrorMessage).not.toContain("deadbeefsecret");

      const logs = await db.select().from(publishLogs).where(eq(publishLogs.jobId, job.id));
      for (const log of logs) {
        expect(log.message).not.toContain(secretAccessKeyId);
        expect(log.message).not.toContain(secretKey);
        expect(log.message).not.toContain("deadbeefsecret");
      }
    } finally {
      useMockR2 = false;
      mockHeadObject.mockReset();
      mockPresignGetUrl.mockReset();
      mockGetPublicUrl.mockReset();
      await close();
    }
  });

  it("fails closed on partial BYOK credentials and uses oauthEnv only when no BYOK keys are configured", async () => {
    const { db, close } = await createTestDb();
    try {
      const { vault, connection: idOnlyConn } = await seedJobFixture(db, {
        platform: "youtube",
        authMode: "oauth",
        credentials: {
          accessToken: "old-yt-tok",
          refreshToken: "yt-refresh-tok",
        },
        byokAppConfig: {
          clientId: "partial-byok-id-only",
        },
        tokenExpiresAt: new Date(Date.now() + 2 * 60 * 1000),
      });

      const fetchSpy = vi.fn<typeof fetch>();
      await expect(
        ensureFreshConnectionCredentials(
          db,
          vault,
          idOnlyConn,
          {
            googleClientId: "env-paired-id",
            googleClientSecret: "env-paired-secret",
          },
          fetchSpy
        )
      ).rejects.toThrow("Incomplete workspace BYOK OAuth credentials");
      expect(fetchSpy).not.toHaveBeenCalled();

      const { connection: secretOnlyConn } = await seedJobFixture(db, {
        platform: "youtube",
        authMode: "oauth",
        credentials: {
          accessToken: "old-yt-tok",
          refreshToken: "yt-refresh-tok",
        },
        byokAppConfig: {
          clientSecret: "partial-byok-secret-only",
        },
        tokenExpiresAt: new Date(Date.now() + 2 * 60 * 1000),
      });

      await expect(
        ensureFreshConnectionCredentials(
          db,
          vault,
          secretOnlyConn,
          {
            googleClientId: "env-paired-id",
            googleClientSecret: "env-paired-secret",
          },
          fetchSpy
        )
      ).rejects.toThrow("Incomplete workspace BYOK OAuth credentials");
      expect(fetchSpy).not.toHaveBeenCalled();

      const { connection: metaPartialConn } = await seedJobFixture(db, {
        platform: "instagram",
        authMode: "oauth",
        credentials: {
          accessToken: "short-meta-tok",
          igUserId: "ig_partial",
        },
        byokAppConfig: {
          appSecret: "partial-meta-secret-only",
        },
        tokenExpiresAt: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000),
      });

      await expect(
        ensureFreshConnectionCredentials(
          db,
          vault,
          metaPartialConn,
          {
            metaAppId: "env-meta-id",
            metaAppSecret: "env-meta-secret",
          },
          fetchSpy
        )
      ).rejects.toThrow("Incomplete workspace BYOK OAuth credentials");
      expect(fetchSpy).not.toHaveBeenCalled();

      // When neither BYOK id nor secret is set, global oauthEnv is still used.
      const { connection: envOnlyConn } = await seedJobFixture(db, {
        platform: "youtube",
        authMode: "oauth",
        credentials: {
          accessToken: "old-yt-tok",
          refreshToken: "yt-refresh-tok",
        },
        tokenExpiresAt: new Date(Date.now() + 2 * 60 * 1000),
      });

      let capturedBody = "";
      await ensureFreshConnectionCredentials(
        db,
        vault,
        envOnlyConn,
        {
          googleClientId: "env-paired-id",
          googleClientSecret: "env-paired-secret",
        },
        vi.fn(async (_input, init) => {
          capturedBody = String(init?.body ?? "");
          return new Response(
            JSON.stringify({ access_token: "fresh-yt-tok", expires_in: 3600 }),
            { status: 200 }
          );
        })
      );

      const params = new URLSearchParams(capturedBody);
      expect(params.get("client_id")).toBe("env-paired-id");
      expect(params.get("client_secret")).toBe("env-paired-secret");
    } finally {
      await close();
    }
  });

  it("expires transient retries as FAILED once graceMinutes is exceeded and redacts webhookUrl on delivery failure", async () => {
    const { db, close } = await createTestDb();
    try {
      const webhookUrl = "https://hooks.autoup.dev/secret-webhook-token-999";
      const { vault, job } = await seedJobFixture(db, {
        dryRun: true,
        platform: "instagram",
        maxAttempts: 5,
        graceMinutes: 10,
        scheduledAt: new Date(Date.now() - 20 * 60 * 1000),
        webhookUrl,
      });

      const mockFetch: typeof fetch = vi.fn(async () => {
        throw new Error(`POST ${webhookUrl} connection reset`);
      });

      await executeClaimedJob(db, vault, job, {
        fetchImpl: mockFetch,
        adapterFactory: () => ({
          platform: "instagram",
          publish: async () => {
            throw new PlatformApiError({
              status: 400,
              code: 2207077,
              message: "Transient media fetch error 2207077",
            });
          },
        }),
      });

      const [updated] = await db.select().from(publishJobs).where(eq(publishJobs.id, job.id));
      expect(updated.status).toBe("FAILED");
      expect(updated.attempts).toBe(1);

      const logs = await db.select().from(publishLogs).where(eq(publishLogs.jobId, job.id));
      const warnLog = logs.find((l) => l.level === "WARN");
      expect(warnLog).toBeDefined();
      expect(warnLog!.message).not.toContain(webhookUrl);
      expect(warnLog!.message).toContain("[REDACTED]");
    } finally {
      await close();
    }
  });

  it("skips live IG trend refresh when explicit resolvedCaption is already populated", async () => {
    const { db, close } = await createTestDb();
    try {
      const { vault, job } = await seedJobFixture(db, {
        dryRun: false,
        platform: "instagram",
        authMode: "byok_token",
        sourceType: "gdrive",
        sourceKey: "drv_explicit_cap",
        credentials: {
          accessToken: "ig-explicit-tok",
          igUserId: "ig_explicit_1",
        },
      });
      await db
        .update(publishJobs)
        .set({ resolvedCaption: "Explicit caption #one #two #three #four #five" })
        .where(eq(publishJobs.id, job.id));
      const [explicitJob] = await db.select().from(publishJobs).where(eq(publishJobs.id, job.id));

      const fetchSpy = vi.fn<typeof fetch>(async (input) => {
        throw new Error(`Unexpected fetch URL: ${String(input)}`);
      });

      await executeClaimedJob(db, vault, explicitJob, {
        fetchImpl: fetchSpy,
        adapterFactory: () => ({
          platform: "instagram",
          publish: async () => {
            throw new PlatformApiError({ status: 422, message: "Stop before drive" });
          },
        }),
      });

      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      await close();
    }
  });

  it("suppresses duplicate NEEDS_ACTION webhook alerts when connection is already paused", async () => {
    const { db, close } = await createTestDb();
    try {
      const webhookUrl = "https://hooks.autoup.dev/dedupe-hook";
      const { vault, connection, job } = await seedJobFixture(db, {
        dryRun: true,
        platform: "instagram",
        webhookUrl,
      });

      const webhookCalls: unknown[] = [];
      const mockFetch: typeof fetch = vi.fn(async () => {
        webhookCalls.push(1);
        return new Response("ok", { status: 200 });
      });

      await executeClaimedJob(db, vault, job, {
        fetchImpl: mockFetch,
        adapterFactory: () => ({
          platform: "instagram",
          publish: async () => {
            // Simulate a concurrent worker transitioning the connection just before our UPDATE runs.
            await db
              .update(platformConnections)
              .set({ status: "NEEDS_ACTION" })
              .where(eq(platformConnections.id, connection.id));
            throw new PlatformApiError({
              status: 400,
              code: 190,
              error_subcode: 5258005,
              message: "Checkpoint",
            });
          },
        }),
      });

      const [updatedJob] = await db.select().from(publishJobs).where(eq(publishJobs.id, job.id));
      expect(updatedJob.status).toBe("NEEDS_ACTION");
      expect(webhookCalls).toHaveLength(0);
    } finally {
      await close();
    }
  });
});
