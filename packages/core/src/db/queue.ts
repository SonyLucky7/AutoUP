import { sql } from "drizzle-orm";
import type { AutoUpDb } from "./client.js";
import {
  publishJobs,
  type PublishJobRow,
  type PublishJobStatus,
  type PublishPlatform,
} from "./schema.js";

export interface EnqueueBulkItem {
  assetId: string;
  slotKey: string;
  scheduledAt: Date;
  nextRunAt?: Date;
  resolvedCaption?: string | null;
  resolvedTitle?: string | null;
  resolvedTags?: string | null;
  maxAttempts?: number;
}

export interface EnqueueBulkInput {
  workspaceId: string;
  platform: PublishPlatform;
  connectionId: string;
  items: EnqueueBulkItem[];
}

export interface EnqueueBulkResult {
  created: number;
  skippedDuplicates: number;
  jobs: PublishJobRow[];
}

export type ClaimedJob = PublishJobRow;

function toDate(value: unknown): Date {
  return value instanceof Date ? value : new Date(String(value));
}

function toNullableDate(value: unknown): Date | null {
  if (value === null || value === undefined) return null;
  return toDate(value);
}

function mapRawPublishJob(row: Record<string, unknown>): ClaimedJob {
  return {
    id: String(row.id),
    workspaceId: String(row.workspace_id),
    assetId: String(row.asset_id),
    connectionId: String(row.connection_id),
    platform: String(row.platform) as PublishPlatform,
    slotKey: String(row.slot_key),
    scheduledAt: toDate(row.scheduled_at),
    status: String(row.status) as PublishJobStatus,
    attempts: Number(row.attempts),
    maxAttempts: Number(row.max_attempts),
    nextRunAt: toDate(row.next_run_at),
    lockedBy: row.locked_by === null || row.locked_by === undefined ? null : String(row.locked_by),
    lockedAt: toNullableDate(row.locked_at),
    resolvedCaption:
      row.resolved_caption === null || row.resolved_caption === undefined
        ? null
        : String(row.resolved_caption),
    resolvedTitle:
      row.resolved_title === null || row.resolved_title === undefined
        ? null
        : String(row.resolved_title),
    resolvedTags:
      row.resolved_tags === null || row.resolved_tags === undefined
        ? null
        : String(row.resolved_tags),
    publishedExternalId:
      row.published_external_id === null || row.published_external_id === undefined
        ? null
        : String(row.published_external_id),
    publishedPermalink:
      row.published_permalink === null || row.published_permalink === undefined
        ? null
        : String(row.published_permalink),
    lastErrorCode:
      row.last_error_code === null || row.last_error_code === undefined
        ? null
        : String(row.last_error_code),
    lastErrorMessage:
      row.last_error_message === null || row.last_error_message === undefined
        ? null
        : String(row.last_error_message),
    publishedAt: toNullableDate(row.published_at),
  };
}

function extractRows(result: unknown): Record<string, unknown>[] {
  if (result && typeof result === "object" && "rows" in result) {
    const rows = (result as { rows?: unknown }).rows;
    if (Array.isArray(rows)) {
      return rows as Record<string, unknown>[];
    }
  }
  return [];
}

export async function enqueueBulkJobs(
  db: AutoUpDb,
  input: EnqueueBulkInput
): Promise<EnqueueBulkResult> {
  if (input.items.length === 0) {
    return { created: 0, skippedDuplicates: 0, jobs: [] };
  }

  const values = input.items.map((item) => ({
    workspaceId: input.workspaceId,
    assetId: item.assetId,
    connectionId: input.connectionId,
    platform: input.platform,
    slotKey: item.slotKey,
    scheduledAt: item.scheduledAt,
    nextRunAt: item.nextRunAt ?? item.scheduledAt,
    resolvedCaption: item.resolvedCaption ?? null,
    resolvedTitle: item.resolvedTitle ?? null,
    resolvedTags: item.resolvedTags ?? null,
    maxAttempts: item.maxAttempts ?? 3,
  }));

  const inserted = await db
    .insert(publishJobs)
    .values(values)
    .onConflictDoNothing({
      target: [publishJobs.workspaceId, publishJobs.platform, publishJobs.slotKey],
    })
    .returning();

  return {
    created: inserted.length,
    skippedDuplicates: input.items.length - inserted.length,
    jobs: inserted,
  };
}

export async function claimNextJobs(
  db: AutoUpDb,
  workerId: string,
  limit = 10
): Promise<ClaimedJob[]> {
  if (!Number.isFinite(limit) || limit <= 0) {
    return [];
  }

  const safeLimit = Math.floor(limit);
  if (safeLimit <= 0) {
    return [];
  }
  const result = await db.execute(sql`
    UPDATE publish_jobs
    SET status = 'RUNNING',
        locked_by = ${workerId},
        locked_at = NOW()
    WHERE id IN (
      SELECT j.id
      FROM publish_jobs j
      JOIN platform_connections c ON c.id = j.connection_id
      WHERE j.status IN ('QUEUED', 'RETRY')
        AND j.next_run_at <= NOW()
        AND c.status = 'CONNECTED'
      ORDER BY j.next_run_at ASC
      LIMIT ${safeLimit}
      FOR UPDATE OF j SKIP LOCKED
    )
    RETURNING *
  `);

  return extractRows(result).map(mapRawPublishJob);
}

export async function recoverStaleLocks(
  db: AutoUpDb,
  olderThanMinutes = 15
): Promise<number> {
  if (!Number.isFinite(olderThanMinutes) || olderThanMinutes <= 0) {
    throw new RangeError("olderThanMinutes must be a positive finite number");
  }

  const result = await db.execute(sql`
    UPDATE publish_jobs
    SET status = CASE WHEN attempts >= max_attempts THEN 'FAILED' ELSE 'RETRY' END,
        locked_by = NULL,
        locked_at = NULL,
        next_run_at = NOW(),
        last_error_code = CASE
          WHEN attempts >= max_attempts THEN 'MAX_ATTEMPTS_EXCEEDED'
          ELSE 'STALE_LOCK_RECOVERED'
        END,
        last_error_message = CASE
          WHEN attempts >= max_attempts THEN 'Exceeded max_attempts after stale RUNNING lock'
          ELSE 'Recovered stale RUNNING lock after worker timeout'
        END
    WHERE status = 'RUNNING'
      AND locked_at IS NOT NULL
      AND locked_at < NOW() - (${olderThanMinutes}::double precision * INTERVAL '1 minute')
    RETURNING id
  `);

  return extractRows(result).length;
}
