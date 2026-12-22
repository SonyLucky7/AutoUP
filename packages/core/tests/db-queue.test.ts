import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "./helpers/test-db.js";
import {
  users,
  workspaces,
  platformConnections,
  scheduleRules,
  mediaAssets,
  publishJobs,
  publishLogs,
  trendSnapshots,
} from "../src/db/schema.js";
import {
  enqueueBulkJobs,
  claimNextJobs,
  recoverStaleLocks,
} from "../src/db/queue.js";

describe("Postgres Job Queue & Slot Lock", () => {
  it("prevents duplicate slot_key inserts per workspace+platform", async () => {
    const { db, close } = await createTestDb();
    try {
      const [u] = await db.insert(users).values({ email: "dev@autoup.dev", name: "Dev" }).returning();
      const [ws] = await db.insert(workspaces).values({ ownerId: u.id, name: "CarLab X", slug: "carlabx" }).returning();
      const [conn] = await db.insert(platformConnections).values({
        workspaceId: ws.id,
        platform: "instagram",
        authMode: "byok_token",
        status: "CONNECTED",
        accountLabel: "@carlabx_official",
        externalAccountId: "ig_1",
        credentialsEncrypted: "v1:a:b:c",
      }).returning();
      const [a1] = await db.insert(mediaAssets).values({
        workspaceId: ws.id,
        sourceType: "gdrive",
        sourceKey: "drv_1",
        filename: "001.mp4",
        sortOrder: 1,
      }).returning();
      const [a2] = await db.insert(mediaAssets).values({
        workspaceId: ws.id,
        sourceType: "gdrive",
        sourceKey: "drv_2",
        filename: "002.mp4",
        sortOrder: 2,
      }).returning();

      const r1 = await enqueueBulkJobs(db, {
        workspaceId: ws.id,
        platform: "instagram",
        connectionId: conn.id,
        items: [
          { assetId: a1.id, slotKey: "2026-12-23 12:30", scheduledAt: new Date("2026-12-23T07:00:00Z") },
          { assetId: a2.id, slotKey: "2026-12-23 12:30", scheduledAt: new Date("2026-12-23T07:00:00Z") },
        ],
      });
      expect(r1.created).toBe(1);
      expect(r1.skippedDuplicates).toBe(1);
      expect(r1.jobs).toHaveLength(1);

      const r2 = await enqueueBulkJobs(db, {
        workspaceId: ws.id,
        platform: "instagram",
        connectionId: conn.id,
        items: [
          { assetId: a2.id, slotKey: "2026-12-23 12:30", scheduledAt: new Date("2026-12-23T07:00:00Z") },
        ],
      });
      expect(r2.created).toBe(0);
      expect(r2.skippedDuplicates).toBe(1);
      expect(r2.jobs).toHaveLength(0);
    } finally {
      await close();
    }
  });

  it("allows the same slot_key across different platforms and workspaces", async () => {
    const { db, close } = await createTestDb();
    try {
      const [u] = await db.insert(users).values({ email: "multi@autoup.dev", name: "Multi" }).returning();
      const [ws1, ws2] = await db.insert(workspaces).values([
        { ownerId: u.id, name: "WS1", slug: "ws1" },
        { ownerId: u.id, name: "WS2", slug: "ws2" },
      ]).returning();
      const [ig1, yt1, ig2] = await db.insert(platformConnections).values([
        {
          workspaceId: ws1.id,
          platform: "instagram",
          authMode: "byok_token",
          status: "CONNECTED",
          accountLabel: "@ws1",
          externalAccountId: "ig_ws1",
          credentialsEncrypted: "v1:a",
        },
        {
          workspaceId: ws1.id,
          platform: "youtube",
          authMode: "oauth",
          status: "CONNECTED",
          accountLabel: "WS1 YT",
          externalAccountId: "yt_ws1",
          credentialsEncrypted: "v1:b",
        },
        {
          workspaceId: ws2.id,
          platform: "instagram",
          authMode: "byok_token",
          status: "CONNECTED",
          accountLabel: "@ws2",
          externalAccountId: "ig_ws2",
          credentialsEncrypted: "v1:c",
        },
      ]).returning();
      const [a1, a2] = await db.insert(mediaAssets).values([
        { workspaceId: ws1.id, sourceType: "r2", sourceKey: "1.mp4", filename: "1.mp4", sortOrder: 1 },
        { workspaceId: ws2.id, sourceType: "r2", sourceKey: "2.mp4", filename: "2.mp4", sortOrder: 1 },
      ]).returning();
      const scheduledAt = new Date("2026-12-23T07:00:00Z");

      const rIg1 = await enqueueBulkJobs(db, {
        workspaceId: ws1.id,
        platform: "instagram",
        connectionId: ig1.id,
        items: [{ assetId: a1.id, slotKey: "2026-12-23 12:30", scheduledAt }],
      });
      const rYt1 = await enqueueBulkJobs(db, {
        workspaceId: ws1.id,
        platform: "youtube",
        connectionId: yt1.id,
        items: [{ assetId: a1.id, slotKey: "2026-12-23 12:30", scheduledAt }],
      });
      const rIg2 = await enqueueBulkJobs(db, {
        workspaceId: ws2.id,
        platform: "instagram",
        connectionId: ig2.id,
        items: [{ assetId: a2.id, slotKey: "2026-12-23 12:30", scheduledAt }],
      });

      expect(rIg1.created).toBe(1);
      expect(rYt1.created).toBe(1);
      expect(rIg2.created).toBe(1);
    } finally {
      await close();
    }
  });

  it("handles empty enqueueBulkJobs input without hitting the database", async () => {
    const { db, close } = await createTestDb();
    try {
      const result = await enqueueBulkJobs(db, {
        workspaceId: "00000000-0000-0000-0000-000000000000",
        platform: "instagram",
        connectionId: "00000000-0000-0000-0000-000000000001",
        items: [],
      });
      expect(result).toEqual({ created: 0, skippedDuplicates: 0, jobs: [] });
    } finally {
      await close();
    }
  });

  it("claims distinct due jobs with FOR UPDATE SKIP LOCKED across concurrent workers and recovers stale locks", async () => {
    const { db, close } = await createTestDb();
    try {
      const [u] = await db.insert(users).values({ email: "w@autoup.dev", name: "W" }).returning();
      const [ws] = await db.insert(workspaces).values({ ownerId: u.id, name: "Ch", slug: "ch" }).returning();
      const [conn] = await db.insert(platformConnections).values({
        workspaceId: ws.id,
        platform: "youtube",
        authMode: "oauth",
        status: "CONNECTED",
        accountLabel: "CarLab",
        externalAccountId: "yt_1",
        credentialsEncrypted: "v1:x",
      }).returning();
      const [a1, a2] = await db.insert(mediaAssets).values([
        { workspaceId: ws.id, sourceType: "r2", sourceKey: "1.mp4", filename: "1.mp4", sortOrder: 1 },
        { workspaceId: ws.id, sourceType: "r2", sourceKey: "2.mp4", filename: "2.mp4", sortOrder: 2 },
      ]).returning();

      const due = new Date(Date.now() - 60_000);
      await enqueueBulkJobs(db, {
        workspaceId: ws.id,
        platform: "youtube",
        connectionId: conn.id,
        items: [
          { assetId: a1.id, slotKey: "2026-12-22 12:30", scheduledAt: due },
          { assetId: a2.id, slotKey: "2026-12-22 20:30", scheduledAt: due },
        ],
      });

      const [c1, c2] = await Promise.all([
        claimNextJobs(db, "worker-a", 1),
        claimNextJobs(db, "worker-b", 1),
      ]);
      expect(c1).toHaveLength(1);
      expect(c2).toHaveLength(1);
      expect(c1[0].id).not.toBe(c2[0].id);
      expect(c1[0].status).toBe("RUNNING");
      expect(c1[0].lockedBy).toBe("worker-a");
      expect(c1[0].lockedAt).toBeInstanceOf(Date);
      expect(c1[0].scheduledAt).toBeInstanceOf(Date);
      expect(c1[0].nextRunAt).toBeInstanceOf(Date);
      expect(c1[0].workspaceId).toBe(ws.id);
      expect(c1[0].connectionId).toBe(conn.id);

      // Fresh lock should not be recovered
      expect(await recoverStaleLocks(db, 15)).toBe(0);

      // Simulate stale lock from crashed worker
      await db.update(publishJobs).set({ lockedAt: new Date(Date.now() - 20 * 60_000) });
      const recovered = await recoverStaleLocks(db, 15);
      expect(recovered).toBe(2);

      const rows = await db.select().from(publishJobs);
      for (const row of rows) {
        expect(row.status).toBe("RETRY");
        expect(row.lockedBy).toBeNull();
        expect(row.lockedAt).toBeNull();
      }
    } finally {
      await close();
    }
  });

  it("skips jobs on NEEDS_ACTION connections and future next_run_at jobs, while claiming due RETRY jobs", async () => {
    const { db, close } = await createTestDb();
    try {
      const [u] = await db.insert(users).values({ email: "skip@autoup.dev", name: "Skip" }).returning();
      const [ws] = await db.insert(workspaces).values({ ownerId: u.id, name: "SkipWS", slug: "skip-ws" }).returning();
      const [okConn, pausedConn] = await db.insert(platformConnections).values([
        {
          workspaceId: ws.id,
          platform: "instagram",
          authMode: "byok_token",
          status: "CONNECTED",
          accountLabel: "@ok",
          externalAccountId: "ig_ok",
          credentialsEncrypted: "v1:ok",
        },
        {
          workspaceId: ws.id,
          platform: "facebook",
          authMode: "byok_token",
          status: "NEEDS_ACTION",
          accountLabel: "Paused Page",
          externalAccountId: "fb_paused",
          credentialsEncrypted: "v1:paused",
        },
      ]).returning();
      const [asset] = await db.insert(mediaAssets).values({
        workspaceId: ws.id,
        sourceType: "gdrive",
        sourceKey: "drv_s",
        filename: "s.mp4",
        sortOrder: 1,
      }).returning();

      const due = new Date(Date.now() - 120_000);
      const future = new Date(Date.now() + 3_600_000);

      await enqueueBulkJobs(db, {
        workspaceId: ws.id,
        platform: "facebook",
        connectionId: pausedConn.id,
        items: [{ assetId: asset.id, slotKey: "2026-12-22 10:00", scheduledAt: due }],
      });
      const okResult = await enqueueBulkJobs(db, {
        workspaceId: ws.id,
        platform: "instagram",
        connectionId: okConn.id,
        items: [
          { assetId: asset.id, slotKey: "2026-12-22 11:00", scheduledAt: due },
          { assetId: asset.id, slotKey: "2026-12-22 23:00", scheduledAt: future },
        ],
      });

      const retryJobId = okResult.jobs.find((j) => j.slotKey === "2026-12-22 11:00")!.id;
      await db.update(publishJobs).set({ status: "RETRY" }).where(eq(publishJobs.id, retryJobId));

      const claimed = await claimNextJobs(db, "worker-check", 10);
      expect(claimed).toHaveLength(1);
      expect(claimed[0].id).toBe(retryJobId);
      expect(claimed[0].status).toBe("RUNNING");
    } finally {
      await close();
    }
  });

  it("supports all 8 schema tables with defaults and foreign keys", async () => {
    const { db, close } = await createTestDb();
    try {
      const [u] = await db.insert(users).values({ email: "all@autoup.dev", name: "All" }).returning();
      const [ws] = await db.insert(workspaces).values({ ownerId: u.id, name: "All WS", slug: "all-ws" }).returning();
      expect(ws.timezone).toBe("Asia/Kolkata");
      expect(ws.dryRun).toBe(false);

      const [rule] = await db.insert(scheduleRules).values({ workspaceId: ws.id, name: "Default Rule" }).returning();
      expect(rule.slotsJson).toEqual(["12:30", "20:30"]);
      expect(rule.platformsJson).toEqual(["instagram", "youtube", "facebook"]);
      expect(rule.maxHashtags).toBe(5);
      expect(rule.lowercaseTagsOnly).toBe(true);
      expect(rule.ytUseNativeSchedule).toBe(true);
      expect(rule.graceMinutes).toBe(180);
      expect(rule.active).toBe(true);

      const [conn] = await db.insert(platformConnections).values({
        workspaceId: ws.id,
        platform: "instagram",
        authMode: "oauth",
        accountLabel: "@all",
        externalAccountId: "ig_all",
        credentialsEncrypted: "v1:cred",
      }).returning();
      expect(conn.status).toBe("CONNECTED");

      const [asset] = await db.insert(mediaAssets).values({
        workspaceId: ws.id,
        sourceType: "r2",
        sourceKey: "videos/001.mp4",
        filename: "001.mp4",
        bytesSize: 350_000_000,
      }).returning();
      expect(asset.status).toBe("READY");
      expect(asset.sortOrder).toBe(0);
      expect(asset.bytesSize).toBe(350_000_000);

      const now = new Date();
      const [job] = await db.insert(publishJobs).values({
        workspaceId: ws.id,
        assetId: asset.id,
        connectionId: conn.id,
        platform: "instagram",
        slotKey: "2026-12-24 12:30",
        scheduledAt: now,
        nextRunAt: now,
      }).returning();
      expect(job.status).toBe("QUEUED");
      expect(job.attempts).toBe(0);
      expect(job.maxAttempts).toBe(3);

      const [log] = await db.insert(publishLogs).values({
        jobId: job.id,
        level: "INFO",
        step: "init_container",
        message: "Container initialized",
        metaJson: { containerId: "cnt_1" },
      }).returning();
      expect(log.metaJson).toEqual({ containerId: "cnt_1" });

      const [snap] = await db.insert(trendSnapshots).values({
        workspaceId: ws.id,
        platform: "instagram",
        seedTagsJson: ["cars", "reels"],
        rankedTagsJson: [{ tag: "supercars", score: 0.94 }],
        samplePostsAnalyzed: 42,
        expiresAt: new Date(now.getTime() + 6 * 3_600_000),
      }).returning();
      expect(snap.samplePostsAnalyzed).toBe(42);
      expect(snap.rankedTagsJson).toEqual([{ tag: "supercars", score: 0.94 }]);
    } finally {
      await close();
    }
  });

  it("marks stale RUNNING jobs FAILED when attempts >= maxAttempts and RETRY otherwise", async () => {
    const { db, close } = await createTestDb();
    try {
      const [u] = await db.insert(users).values({ email: "max@autoup.dev", name: "Max" }).returning();
      const [ws] = await db.insert(workspaces).values({ ownerId: u.id, name: "MaxWS", slug: "max-ws" }).returning();
      const [conn] = await db.insert(platformConnections).values({
        workspaceId: ws.id,
        platform: "instagram",
        authMode: "byok_token",
        status: "CONNECTED",
        accountLabel: "@max",
        externalAccountId: "ig_max",
        credentialsEncrypted: "v1:max",
      }).returning();
      const [asset] = await db.insert(mediaAssets).values({
        workspaceId: ws.id,
        sourceType: "r2",
        sourceKey: "max.mp4",
        filename: "max.mp4",
        sortOrder: 1,
      }).returning();

      const staleAt = new Date(Date.now() - 20 * 60_000);
      const [exhausted, retryable] = await db.insert(publishJobs).values([
        {
          workspaceId: ws.id,
          assetId: asset.id,
          connectionId: conn.id,
          platform: "instagram",
          slotKey: "2026-12-25 12:30",
          scheduledAt: staleAt,
          nextRunAt: staleAt,
          status: "RUNNING",
          attempts: 3,
          maxAttempts: 3,
          lockedBy: "crashed-a",
          lockedAt: staleAt,
        },
        {
          workspaceId: ws.id,
          assetId: asset.id,
          connectionId: conn.id,
          platform: "instagram",
          slotKey: "2026-12-25 20:30",
          scheduledAt: staleAt,
          nextRunAt: staleAt,
          status: "RUNNING",
          attempts: 2,
          maxAttempts: 3,
          lockedBy: "crashed-b",
          lockedAt: staleAt,
        },
      ]).returning();

      const recovered = await recoverStaleLocks(db, 15);
      expect(recovered).toBe(2);

      const [exhaustedAfter] = await db.select().from(publishJobs).where(eq(publishJobs.id, exhausted.id));
      expect(exhaustedAfter.status).toBe("FAILED");
      expect(exhaustedAfter.lastErrorCode).toBe("MAX_ATTEMPTS_EXCEEDED");
      expect(exhaustedAfter.lockedBy).toBeNull();
      expect(exhaustedAfter.lockedAt).toBeNull();

      const [retryableAfter] = await db.select().from(publishJobs).where(eq(publishJobs.id, retryable.id));
      expect(retryableAfter.status).toBe("RETRY");
      expect(retryableAfter.lastErrorCode).toBe("STALE_LOCK_RECOVERED");
      expect(retryableAfter.lockedBy).toBeNull();
      expect(retryableAfter.lockedAt).toBeNull();
    } finally {
      await close();
    }
  });

  it("validates limit and olderThanMinutes bounds cleanly", async () => {
    const { db, close } = await createTestDb();
    try {
      expect(await claimNextJobs(db, "worker-x", 0)).toEqual([]);
      expect(await claimNextJobs(db, "worker-x", -3)).toEqual([]);
      expect(await claimNextJobs(db, "worker-x", Number.NaN)).toEqual([]);
      expect(await claimNextJobs(db, "worker-x", Number.POSITIVE_INFINITY)).toEqual([]);

      await expect(recoverStaleLocks(db, 0)).rejects.toThrow(RangeError);
      await expect(recoverStaleLocks(db, -5)).rejects.toThrow(RangeError);
      await expect(recoverStaleLocks(db, Number.NaN)).rejects.toThrow(RangeError);
      await expect(recoverStaleLocks(db, Number.POSITIVE_INFINITY)).rejects.toThrow(RangeError);
    } finally {
      await close();
    }
  });
});
