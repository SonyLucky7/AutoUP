import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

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

export const users = pgTable("users", {
  id: uuid("id").defaultRandom().primaryKey(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  passwordHash: text("password_hash"),
  avatarUrl: text("avatar_url"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const workspaces = pgTable("workspaces", {
  id: uuid("id").defaultRandom().primaryKey(),
  ownerId: uuid("owner_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  timezone: text("timezone").notNull().default("Asia/Kolkata"),
  dryRun: boolean("dry_run").notNull().default(false),
  webhookUrlEncrypted: text("webhook_url_encrypted"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const platformConnections = pgTable("platform_connections", {
  id: uuid("id").defaultRandom().primaryKey(),
  workspaceId: uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  platform: text("platform").$type<PlatformType>().notNull(),
  authMode: text("auth_mode").$type<AuthMode>().notNull(),
  status: text("status").$type<ConnectionStatus>().notNull().default("CONNECTED"),
  accountLabel: text("account_label").notNull(),
  externalAccountId: text("external_account_id").notNull(),
  credentialsEncrypted: text("credentials_encrypted").notNull(),
  byokAppConfigEncrypted: text("byok_app_config_encrypted"),
  tokenExpiresAt: timestamp("token_expires_at", { withTimezone: true }),
  lastError: text("last_error"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const scheduleRules = pgTable("schedule_rules", {
  id: uuid("id").defaultRandom().primaryKey(),
  workspaceId: uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  slotsJson: jsonb("slots_json")
    .$type<string[]>()
    .notNull()
    .default(["12:30", "20:30"]),
  platformsJson: jsonb("platforms_json")
    .$type<PublishPlatform[]>()
    .notNull()
    .default(["instagram", "youtube", "facebook"]),
  maxHashtags: integer("max_hashtags").notNull().default(5),
  lowercaseTagsOnly: boolean("lowercase_tags_only").notNull().default(true),
  igKeywordTemplate: text("ig_keyword_template"),
  ytDefaultPlaylistId: text("yt_default_playlist_id"),
  ytUseNativeSchedule: boolean("yt_use_native_schedule").notNull().default(true),
  graceMinutes: integer("grace_minutes").notNull().default(180),
  active: boolean("active").notNull().default(true),
});

export const mediaAssets = pgTable("media_assets", {
  id: uuid("id").defaultRandom().primaryKey(),
  workspaceId: uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  sourceType: text("source_type").$type<MediaSourceType>().notNull(),
  sourceKey: text("source_key").notNull(),
  filename: text("filename").notNull(),
  sortOrder: integer("sort_order").notNull().default(0),
  bytesSize: bigint("bytes_size", { mode: "number" }),
  mimeType: text("mime_type").default("video/mp4"),
  title: text("title"),
  description: text("description"),
  tagsCsv: text("tags_csv"),
  featuredSubjects: text("featured_subjects"),
  category: text("category"),
  status: text("status").$type<MediaAssetStatus>().notNull().default("READY"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const publishJobs = pgTable(
  "publish_jobs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    assetId: uuid("asset_id")
      .notNull()
      .references(() => mediaAssets.id, { onDelete: "cascade" }),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => platformConnections.id, { onDelete: "cascade" }),
    platform: text("platform").$type<PublishPlatform>().notNull(),
    slotKey: text("slot_key").notNull(),
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }).notNull(),
    status: text("status").$type<PublishJobStatus>().notNull().default("QUEUED"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(3),
    nextRunAt: timestamp("next_run_at", { withTimezone: true }).notNull(),
    lockedBy: text("locked_by"),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    resolvedCaption: text("resolved_caption"),
    resolvedTitle: text("resolved_title"),
    resolvedTags: text("resolved_tags"),
    publishedExternalId: text("published_external_id"),
    publishedPermalink: text("published_permalink"),
    lastErrorCode: text("last_error_code"),
    lastErrorMessage: text("last_error_message"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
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

export const publishLogs = pgTable("publish_logs", {
  id: uuid("id").defaultRandom().primaryKey(),
  jobId: uuid("job_id")
    .notNull()
    .references(() => publishJobs.id, { onDelete: "cascade" }),
  level: text("level").$type<PublishLogLevel>().notNull(),
  step: text("step").$type<PublishLogStep>().notNull(),
  message: text("message").notNull(),
  metaJson: jsonb("meta_json").$type<Record<string, unknown>>(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const trendSnapshots = pgTable("trend_snapshots", {
  id: uuid("id").defaultRandom().primaryKey(),
  workspaceId: uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  platform: text("platform").$type<TrendPlatform>().notNull(),
  seedTagsJson: jsonb("seed_tags_json").$type<string[]>().notNull(),
  rankedTagsJson: jsonb("ranked_tags_json").$type<RankedTag[]>().notNull(),
  samplePostsAnalyzed: integer("sample_posts_analyzed").notNull().default(0),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }).defaultNow().notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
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
  `CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    password_hash TEXT,
    avatar_url TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS workspaces (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
    dry_run BOOLEAN NOT NULL DEFAULT FALSE,
    webhook_url_encrypted TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS platform_connections (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    platform TEXT NOT NULL,
    auth_mode TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'CONNECTED',
    account_label TEXT NOT NULL,
    external_account_id TEXT NOT NULL,
    credentials_encrypted TEXT NOT NULL,
    byok_app_config_encrypted TEXT,
    token_expires_at TIMESTAMPTZ,
    last_error TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS schedule_rules (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    slots_json JSONB NOT NULL DEFAULT '["12:30","20:30"]'::jsonb,
    platforms_json JSONB NOT NULL DEFAULT '["instagram","youtube","facebook"]'::jsonb,
    max_hashtags INTEGER NOT NULL DEFAULT 5,
    lowercase_tags_only BOOLEAN NOT NULL DEFAULT TRUE,
    ig_keyword_template TEXT,
    yt_default_playlist_id TEXT,
    yt_use_native_schedule BOOLEAN NOT NULL DEFAULT TRUE,
    grace_minutes INTEGER NOT NULL DEFAULT 180,
    active BOOLEAN NOT NULL DEFAULT TRUE
  )`,
  `CREATE TABLE IF NOT EXISTS media_assets (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    source_type TEXT NOT NULL,
    source_key TEXT NOT NULL,
    filename TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    bytes_size BIGINT,
    mime_type TEXT DEFAULT 'video/mp4',
    title TEXT,
    description TEXT,
    tags_csv TEXT,
    featured_subjects TEXT,
    category TEXT,
    status TEXT NOT NULL DEFAULT 'READY',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS publish_jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    asset_id UUID NOT NULL REFERENCES media_assets(id) ON DELETE CASCADE,
    connection_id UUID NOT NULL REFERENCES platform_connections(id) ON DELETE CASCADE,
    platform TEXT NOT NULL,
    slot_key TEXT NOT NULL,
    scheduled_at TIMESTAMPTZ NOT NULL,
    status TEXT NOT NULL DEFAULT 'QUEUED',
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 3,
    next_run_at TIMESTAMPTZ NOT NULL,
    locked_by TEXT,
    locked_at TIMESTAMPTZ,
    resolved_caption TEXT,
    resolved_title TEXT,
    resolved_tags TEXT,
    published_external_id TEXT,
    published_permalink TEXT,
    last_error_code TEXT,
    last_error_message TEXT,
    published_at TIMESTAMPTZ
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS publish_jobs_slot_lock_idx
    ON publish_jobs (workspace_id, platform, slot_key)`,
  `CREATE INDEX IF NOT EXISTS publish_jobs_due_idx
    ON publish_jobs (status, next_run_at)`,
  `CREATE TABLE IF NOT EXISTS publish_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    job_id UUID NOT NULL REFERENCES publish_jobs(id) ON DELETE CASCADE,
    level TEXT NOT NULL,
    step TEXT NOT NULL,
    message TEXT NOT NULL,
    meta_json JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS trend_snapshots (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    platform TEXT NOT NULL,
    seed_tags_json JSONB NOT NULL,
    ranked_tags_json JSONB NOT NULL,
    sample_posts_analyzed INTEGER NOT NULL DEFAULT 0,
    fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL
  )`,
];
