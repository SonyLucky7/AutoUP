import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export type PlatformType = "youtube" | "instagram" | "facebook" | "gdrive" | "ai_llm";
export type PublishPlatform = "youtube" | "instagram" | "facebook";
export type AuthMode = "oauth" | "byok_token" | "service_account";
export type ConnectionStatus = "CONNECTED" | "NEEDS_ACTION" | "DISCONNECTED";
export type MediaSourceType = "gdrive" | "r2";
export type MediaAssetStatus = "READY" | "ARCHIVED";
export type PublishJobStatus =
  | "QUEUED"
  | "RUNNING"
  | "RETRY"
  | "PUBLISHED"
  | "FAILED"
  | "NEEDS_ACTION";
export type PublishLogLevel = "INFO" | "WARN" | "ERROR";
export type PublishLogStep =
  | "token_refresh"
  | "seo"
  | "download"
  | "init_container"
  | "upload"
  | "poll"
  | "publish";
export type TrendPlatform = "instagram" | "youtube";

export interface RankedTag {
  tag: string;
  score: number;
}

function generateUuid(): string {
  return globalThis.crypto.randomUUID();
}

export const users = sqliteTable("users", {
  id: text("id").primaryKey().$defaultFn(generateUuid),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  passwordHash: text("password_hash"),
  avatarUrl: text("avatar_url"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const workspaces = sqliteTable("workspaces", {
  id: text("id").primaryKey().$defaultFn(generateUuid),
  ownerId: text("owner_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  timezone: text("timezone").notNull().default("Asia/Kolkata"),
  dryRun: integer("dry_run", { mode: "boolean" }).notNull().default(false),
  webhookUrlEncrypted: text("webhook_url_encrypted"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const platformConnections = sqliteTable("platform_connections", {
  id: text("id").primaryKey().$defaultFn(generateUuid),
  workspaceId: text("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  platform: text("platform").$type<PlatformType>().notNull(),
  authMode: text("auth_mode").$type<AuthMode>().notNull(),
  status: text("status").$type<ConnectionStatus>().notNull().default("CONNECTED"),
  accountLabel: text("account_label").notNull(),
  externalAccountId: text("external_account_id").notNull(),
  credentialsEncrypted: text("credentials_encrypted").notNull(),
  byokAppConfigEncrypted: text("byok_app_config_encrypted"),
  tokenExpiresAt: integer("token_expires_at", { mode: "timestamp_ms" }),
  lastError: text("last_error"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const scheduleRules = sqliteTable("schedule_rules", {
  id: text("id").primaryKey().$defaultFn(generateUuid),
  workspaceId: text("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  slotsJson: text("slots_json", { mode: "json" })
    .$type<string[]>()
    .notNull()
    .$defaultFn(() => ["12:30", "20:30"]),
  platformsJson: text("platforms_json", { mode: "json" })
    .$type<PublishPlatform[]>()
    .notNull()
    .$defaultFn(() => ["instagram", "youtube", "facebook"]),
  maxHashtags: integer("max_hashtags").notNull().default(5),
  lowercaseTagsOnly: integer("lowercase_tags_only", { mode: "boolean" }).notNull().default(true),
  igKeywordTemplate: text("ig_keyword_template"),
  ytDefaultPlaylistId: text("yt_default_playlist_id"),
  ytUseNativeSchedule: integer("yt_use_native_schedule", { mode: "boolean" }).notNull().default(true),
  graceMinutes: integer("grace_minutes").notNull().default(180),
  active: integer("active", { mode: "boolean" }).notNull().default(true),
});

export const mediaAssets = sqliteTable("media_assets", {
  id: text("id").primaryKey().$defaultFn(generateUuid),
  workspaceId: text("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  sourceType: text("source_type").$type<MediaSourceType>().notNull(),
  sourceKey: text("source_key").notNull(),
  filename: text("filename").notNull(),
  sortOrder: integer("sort_order").notNull().default(0),
  bytesSize: integer("bytes_size"),
  mimeType: text("mime_type").default("video/mp4"),
  title: text("title"),
  description: text("description"),
  tagsCsv: text("tags_csv"),
  featuredSubjects: text("featured_subjects"),
  category: text("category"),
  status: text("status").$type<MediaAssetStatus>().notNull().default("READY"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const publishJobs = sqliteTable(
  "publish_jobs",
  {
    id: text("id").primaryKey().$defaultFn(generateUuid),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    assetId: text("asset_id")
      .notNull()
      .references(() => mediaAssets.id, { onDelete: "cascade" }),
    connectionId: text("connection_id")
      .notNull()
      .references(() => platformConnections.id, { onDelete: "cascade" }),
    platform: text("platform").$type<PublishPlatform>().notNull(),
    slotKey: text("slot_key").notNull(),
    scheduledAt: integer("scheduled_at", { mode: "timestamp_ms" }).notNull(),
    status: text("status").$type<PublishJobStatus>().notNull().default("QUEUED"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(3),
    nextRunAt: integer("next_run_at", { mode: "timestamp_ms" }).notNull(),
    lockedBy: text("locked_by"),
    lockedAt: integer("locked_at", { mode: "timestamp_ms" }),
    resolvedCaption: text("resolved_caption"),
    resolvedTitle: text("resolved_title"),
    resolvedTags: text("resolved_tags"),
    publishedExternalId: text("published_external_id"),
    publishedPermalink: text("published_permalink"),
    lastErrorCode: text("last_error_code"),
    lastErrorMessage: text("last_error_message"),
    publishedAt: integer("published_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    uniqueIndex("publish_jobs_slot_lock_idx").on(
      table.workspaceId,
      table.platform,
      table.slotKey
    ),
    index("publish_jobs_due_idx").on(table.status, table.nextRunAt),
  ]
);

export const publishLogs = sqliteTable("publish_logs", {
  id: text("id").primaryKey().$defaultFn(generateUuid),
  jobId: text("job_id")
    .notNull()
    .references(() => publishJobs.id, { onDelete: "cascade" }),
  level: text("level").$type<PublishLogLevel>().notNull(),
  step: text("step").$type<PublishLogStep>().notNull(),
  message: text("message").notNull(),
  metaJson: text("meta_json", { mode: "json" }).$type<Record<string, unknown>>(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const trendSnapshots = sqliteTable("trend_snapshots", {
  id: text("id").primaryKey().$defaultFn(generateUuid),
  workspaceId: text("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  platform: text("platform").$type<TrendPlatform>().notNull(),
  seedTagsJson: text("seed_tags_json", { mode: "json" }).$type<string[]>().notNull(),
  rankedTagsJson: text("ranked_tags_json", { mode: "json" }).$type<RankedTag[]>().notNull(),
  samplePostsAnalyzed: integer("sample_posts_analyzed").notNull().default(0),
  fetchedAt: integer("fetched_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
});

export type UserRow = typeof users.$inferSelect;
export type WorkspaceRow = typeof workspaces.$inferSelect;
export type ConnectionRow = typeof platformConnections.$inferSelect;
export type ScheduleRuleRow = typeof scheduleRules.$inferSelect;
export type MediaAssetRow = typeof mediaAssets.$inferSelect;
export type PublishJobRow = typeof publishJobs.$inferSelect;
export type PublishLogRow = typeof publishLogs.$inferSelect;
export type TrendSnapshotRow = typeof trendSnapshots.$inferSelect;

export const SCHEMA_DDL_STATEMENTS: string[] = [
  `PRAGMA foreign_keys = ON`,
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    password_hash TEXT,
    avatar_url TEXT,
    created_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('now') * 1000 AS INTEGER))
  )`,
  `CREATE TABLE IF NOT EXISTS workspaces (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
    dry_run INTEGER NOT NULL DEFAULT 0,
    webhook_url_encrypted TEXT,
    created_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('now') * 1000 AS INTEGER))
  )`,
  `CREATE TABLE IF NOT EXISTS platform_connections (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    platform TEXT NOT NULL,
    auth_mode TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'CONNECTED',
    account_label TEXT NOT NULL,
    external_account_id TEXT NOT NULL,
    credentials_encrypted TEXT NOT NULL,
    byok_app_config_encrypted TEXT,
    token_expires_at INTEGER,
    last_error TEXT,
    updated_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('now') * 1000 AS INTEGER))
  )`,
  `CREATE TABLE IF NOT EXISTS schedule_rules (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    slots_json TEXT NOT NULL DEFAULT '["12:30","20:30"]',
    platforms_json TEXT NOT NULL DEFAULT '["instagram","youtube","facebook"]',
    max_hashtags INTEGER NOT NULL DEFAULT 5,
    lowercase_tags_only INTEGER NOT NULL DEFAULT 1,
    ig_keyword_template TEXT,
    yt_default_playlist_id TEXT,
    yt_use_native_schedule INTEGER NOT NULL DEFAULT 1,
    grace_minutes INTEGER NOT NULL DEFAULT 180,
    active INTEGER NOT NULL DEFAULT 1
  )`,
  `CREATE TABLE IF NOT EXISTS media_assets (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    source_type TEXT NOT NULL,
    source_key TEXT NOT NULL,
    filename TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    bytes_size INTEGER,
    mime_type TEXT DEFAULT 'video/mp4',
    title TEXT,
    description TEXT,
    tags_csv TEXT,
    featured_subjects TEXT,
    category TEXT,
    status TEXT NOT NULL DEFAULT 'READY',
    created_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('now') * 1000 AS INTEGER))
  )`,
  `CREATE TABLE IF NOT EXISTS publish_jobs (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    asset_id TEXT NOT NULL REFERENCES media_assets(id) ON DELETE CASCADE,
    connection_id TEXT NOT NULL REFERENCES platform_connections(id) ON DELETE CASCADE,
    platform TEXT NOT NULL,
    slot_key TEXT NOT NULL,
    scheduled_at INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'QUEUED',
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 3,
    next_run_at INTEGER NOT NULL,
    locked_by TEXT,
    locked_at INTEGER,
    resolved_caption TEXT,
    resolved_title TEXT,
    resolved_tags TEXT,
    published_external_id TEXT,
    published_permalink TEXT,
    last_error_code TEXT,
    last_error_message TEXT,
    published_at INTEGER
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS publish_jobs_slot_lock_idx
    ON publish_jobs (workspace_id, platform, slot_key)`,
  `CREATE INDEX IF NOT EXISTS publish_jobs_due_idx
    ON publish_jobs (status, next_run_at)`,
  `CREATE TABLE IF NOT EXISTS publish_logs (
    id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL REFERENCES publish_jobs(id) ON DELETE CASCADE,
    level TEXT NOT NULL,
    step TEXT NOT NULL,
    message TEXT NOT NULL,
    meta_json TEXT,
    created_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('now') * 1000 AS INTEGER))
  )`,
  `CREATE TABLE IF NOT EXISTS trend_snapshots (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    platform TEXT NOT NULL,
    seed_tags_json TEXT NOT NULL,
    ranked_tags_json TEXT NOT NULL,
    sample_posts_analyzed INTEGER NOT NULL DEFAULT 0,
    fetched_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('now') * 1000 AS INTEGER)),
    expires_at INTEGER NOT NULL
  )`,
];
