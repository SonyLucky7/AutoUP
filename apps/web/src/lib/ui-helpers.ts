import type {
  AuthMode,
  ConnectionStatus,
  PlatformType,
  PublishJobStatus,
  PublishLogLevel,
  PublishLogStep,
  PublishPlatform,
} from "@autoup/core/db";
import { validateHashtags } from "@autoup/core/seo";

export const YOUTUBE_TITLE_LIMIT = 100;
export const GITHUB_REPO_URL = "https://github.com/SonyLucky7/AutoUP";

export const COMMON_TIMEZONES = [
  "Asia/Kolkata",
  "UTC",
  "America/New_York",
  "America/Chicago",
  "America/Los_Angeles",
  "Europe/London",
  "Europe/Berlin",
  "Asia/Singapore",
  "Asia/Tokyo",
  "Australia/Sydney",
] as const;

export const PUBLISH_PLATFORM_OPTIONS: ReadonlyArray<{
  id: PublishPlatform;
  label: string;
  shortLabel: string;
}> = [
  { id: "instagram", label: "Instagram Reels", shortLabel: "IG" },
  { id: "youtube", label: "YouTube Shorts", shortLabel: "YT" },
  { id: "facebook", label: "Facebook Page", shortLabel: "FB" },
] as const;

export interface UserDto {
  id: string;
  email: string;
  name: string;
}

export interface WorkspaceDto {
  id: string;
  name: string;
  slug: string;
  timezone: string;
  dryRun: boolean;
  hasWebhook: boolean;
  createdAt: string;
}

export interface OAuthProvidersStatus {
  google: boolean;
  meta: boolean;
}

export interface OAuthRedirectUris {
  google: string;
  meta: string;
}

export interface SetupReadiness {
  hasDrive: boolean;
  hasPublisher: boolean;
  connectedPublishers: PublishPlatform[];
  completedSteps: number;
  totalSteps: number;
  readyToImport: boolean;
}

export interface ConnectionDto {
  id: string;
  workspaceId: string;
  platform: PlatformType;
  authMode: AuthMode;
  status: ConnectionStatus;
  accountLabel: string;
  externalAccountId: string;
  tokenExpiresAt: string | null;
  lastError: string | null;
  hasByokAppConfig: boolean;
  updatedAt: string;
}

export interface ScheduleRuleDto {
  id: string;
  workspaceId: string;
  name: string;
  slotsJson: string[];
  platformsJson: PublishPlatform[];
  maxHashtags: number;
  lowercaseTagsOnly: boolean;
  igKeywordTemplate: string | null;
  ytDefaultPlaylistId: string | null;
  ytUseNativeSchedule: boolean;
  graceMinutes: number;
  active: boolean;
}

export interface PublishLogDto {
  id: string;
  jobId: string;
  level: PublishLogLevel;
  step: PublishLogStep;
  message: string;
  metaJson: Record<string, unknown> | null;
  createdAt: string;
}

export interface JobDto {
  id: string;
  workspaceId: string;
  assetId: string;
  connectionId: string;
  platform: PublishPlatform;
  slotKey: string;
  scheduledAt: string;
  status: PublishJobStatus;
  attempts: number;
  maxAttempts: number;
  nextRunAt: string;
  resolvedCaption: string | null;
  resolvedTitle: string | null;
  resolvedTags: string | null;
  publishedExternalId: string | null;
  publishedPermalink: string | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  publishedAt: string | null;
  filename: string;
  sourceKey: string;
  assetTitle: string | null;
  logs: PublishLogDto[];
}

export interface GeneratedSeoDto {
  platform: PublishPlatform;
  title: string;
  caption: string;
  description: string;
  hashtags: string[];
  tags: string[];
  usedAi: boolean;
}

export interface DrivePreviewFile {
  sourceType: "gdrive";
  sourceKey: string;
  filename: string;
  bytesSize: number;
  mimeType: string;
  orderIndex: number;
  slots: Partial<Record<PublishPlatform, { slotKey: string; scheduledAt: string }>>;
  seo: Partial<Record<PublishPlatform, GeneratedSeoDto>>;
}

export interface DriveScanResponse {
  folderId: string;
  timezone: string;
  platforms: PublishPlatform[];
  files: DrivePreviewFile[];
}

export interface ImportCommitResponse {
  assetsCreated: number;
  jobsCreated: number;
  skippedDuplicates: number;
}

export interface CaptionEvaluation {
  valid: boolean;
  hashtagCount: number;
  maxHashtags: number;
  lowercaseOnly: boolean;
  uppercaseTags: string[];
  badgeText: string;
  error: string | null;
  titleLength?: number;
  titleLimit?: number;
  titleValid?: boolean;
  titleBadgeText?: string;
}

const HASHTAG_RE = /#\S+/g;

export function getSafeExternalUrl(raw?: string | null): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function getSafeSponsorUrl(raw?: string | null): string | null {
  return getSafeExternalUrl(raw);
}

export function getPublicSponsorUrl(): string | null {
  return getSafeSponsorUrl(process.env.NEXT_PUBLIC_SPONSOR_URL);
}

export function withWorkspaceParam(href: string, workspaceId?: string | null): string {
  if (!workspaceId) return href;
  const separator = href.includes("?") ? "&" : "?";
  return `${href}${separator}workspaceId=${encodeURIComponent(workspaceId)}`;
}

export function evaluateCaptionStatus(input: {
  platform: PublishPlatform;
  caption: string;
  title?: string;
  maxHashtags: number;
  lowercaseTagsOnly: boolean;
}): CaptionEvaluation {
  const maxHashtags = Number.isInteger(input.maxHashtags) && input.maxHashtags >= 0 ? input.maxHashtags : 5;
  const lowercaseOnly = Boolean(input.lowercaseTagsOnly);
  const exactCount = input.platform === "instagram";
  const matchedTags = input.caption.match(HASHTAG_RE) ?? [];
  const uppercaseTags = lowercaseOnly ? matchedTags.filter((tag) => tag !== tag.toLowerCase()) : [];

  let tagError: string | null = null;
  try {
    validateHashtags(input.caption, {
      maxHashtags,
      lowercaseOnly,
      exactCount,
    });
  } catch (err) {
    tagError = err instanceof Error ? err.message : "Invalid hashtags";
  }

  let badgeText: string;
  if (tagError) {
    if (uppercaseTags.length > 0 && (matchedTags.length === maxHashtags || !exactCount)) {
      badgeText = `Uppercase: ${uppercaseTags[0]}`;
    } else if (exactCount && matchedTags.length < maxHashtags) {
      badgeText = `${matchedTags.length}/${maxHashtags} tags (need ${maxHashtags})`;
    } else if (matchedTags.length > maxHashtags) {
      badgeText = `${matchedTags.length}/${maxHashtags} tags (max ${maxHashtags})`;
    } else {
      badgeText = `${matchedTags.length}/${maxHashtags} tags invalid`;
    }
  } else if (exactCount) {
    badgeText = lowercaseOnly
      ? `${matchedTags.length}/${maxHashtags} lowercase tags OK`
      : `${matchedTags.length}/${maxHashtags} tags OK`;
  } else {
    badgeText = lowercaseOnly
      ? `${matchedTags.length}/${maxHashtags} lowercase tags`
      : `${matchedTags.length}/${maxHashtags} tags`;
  }

  if (input.platform === "youtube" && input.title !== undefined) {
    const titleLength = input.title.length;
    const titleTrimmed = input.title.trim();
    const titleValid = titleTrimmed.length > 0 && titleLength <= YOUTUBE_TITLE_LIMIT;
    const titleBadgeText =
      titleTrimmed.length === 0
        ? `0/${YOUTUBE_TITLE_LIMIT} chars (required)`
        : titleLength > YOUTUBE_TITLE_LIMIT
          ? `${titleLength}/${YOUTUBE_TITLE_LIMIT} chars (too long)`
          : `${titleLength}/${YOUTUBE_TITLE_LIMIT} chars`;
    const titleError =
      titleTrimmed.length === 0
        ? "YouTube title is required"
        : titleLength > YOUTUBE_TITLE_LIMIT
          ? `YouTube title exceeds ${YOUTUBE_TITLE_LIMIT} characters (${titleLength})`
          : null;

    const combinedError = titleError ?? tagError;
    return {
      valid: titleValid && tagError === null,
      hashtagCount: matchedTags.length,
      maxHashtags,
      lowercaseOnly,
      uppercaseTags,
      badgeText,
      error: combinedError,
      titleLength,
      titleLimit: YOUTUBE_TITLE_LIMIT,
      titleValid,
      titleBadgeText,
    };
  }

  return {
    valid: tagError === null,
    hashtagCount: matchedTags.length,
    maxHashtags,
    lowercaseOnly,
    uppercaseTags,
    badgeText,
    error: tagError,
  };
}

export function getPlatformLabel(platform: PlatformType): string {
  switch (platform) {
    case "instagram":
      return "Instagram Reels";
    case "youtube":
      return "YouTube Shorts";
    case "facebook":
      return "Facebook Page";
    case "gdrive":
      return "Google Drive";
    case "ai_llm":
      return "AI SEO Key";
  }
}

export function getPlatformShortCode(platform: PlatformType): string {
  switch (platform) {
    case "instagram":
      return "IG";
    case "youtube":
      return "YT";
    case "facebook":
      return "FB";
    case "gdrive":
      return "GDRIVE";
    case "ai_llm":
      return "AI";
  }
}

export function formatSlotDate(iso: string | null | undefined, timeZone?: string): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      ...(timeZone ? { timeZone } : {}),
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 16).replace("T", " ");
  }
}

export function formatBytes(bytes: number | null | undefined): string {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function parseApiError(payload: unknown, fallback: string): string {
  if (payload && typeof payload === "object" && "error" in payload) {
    const err = (payload as { error?: unknown }).error;
    if (typeof err === "string" && err.trim().length > 0) {
      return err;
    }
  }
  return fallback;
}

export interface JobRowActions {
  canRunNow: boolean;
  canRetry: boolean;
  showReconnect: boolean;
}

export function getJobRowActions(
  jobStatus: PublishJobStatus,
  connectionStatus?: ConnectionStatus
): JobRowActions {
  const canRetry =
    jobStatus === "FAILED" || jobStatus === "RETRY" || jobStatus === "NEEDS_ACTION";
  const showReconnect =
    canRetry && (jobStatus === "NEEDS_ACTION" || connectionStatus === "NEEDS_ACTION");
  const canRunNow = jobStatus === "QUEUED" || jobStatus === "RETRY";
  return { canRunNow, canRetry, showReconnect };
}

export function parseImportCommitResponse(payload: unknown): ImportCommitResponse | null {
  if (!payload || typeof payload !== "object") return null;
  const candidate = payload as Partial<Record<keyof ImportCommitResponse, unknown>>;
  if (
    typeof candidate.assetsCreated !== "number" ||
    !Number.isFinite(candidate.assetsCreated) ||
    typeof candidate.jobsCreated !== "number" ||
    !Number.isFinite(candidate.jobsCreated) ||
    typeof candidate.skippedDuplicates !== "number" ||
    !Number.isFinite(candidate.skippedDuplicates)
  ) {
    return null;
  }
  return {
    assetsCreated: candidate.assetsCreated,
    jobsCreated: candidate.jobsCreated,
    skippedDuplicates: candidate.skippedDuplicates,
  };
}

export function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

export function isOAuthReadyForCard(
  provider: "google" | "meta" | undefined,
  connection?: ConnectionDto,
  serverProviders?: OAuthProvidersStatus
): boolean {
  if (!provider) return false;
  if (connection?.hasByokAppConfig) return true;
  return Boolean(serverProviders?.[provider]);
}

export function getSetupReadiness(connections: ConnectionDto[]): SetupReadiness {
  const connectedSet = new Set(
    connections.filter((c) => c.status === "CONNECTED").map((c) => c.platform)
  );
  const hasDrive = connectedSet.has("gdrive");
  const connectedPublishers: PublishPlatform[] = [];
  for (const platform of ["instagram", "youtube", "facebook"] as const) {
    if (connectedSet.has(platform)) {
      connectedPublishers.push(platform);
    }
  }
  const hasPublisher = connectedPublishers.length > 0;
  const completedSteps = (hasDrive ? 1 : 0) + (hasPublisher ? 1 : 0);
  return {
    hasDrive,
    hasPublisher,
    connectedPublishers,
    completedSteps,
    totalSteps: 2,
    readyToImport: hasDrive && hasPublisher,
  };
}
