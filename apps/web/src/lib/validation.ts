import type {
  ConnectionRow,
  PlatformType,
  PublishPlatform,
  WorkspaceRow,
} from "@autoup/core/db";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const MAX_PASSWORD_LENGTH = 256;

export const ALL_PLATFORMS: readonly PlatformType[] = [
  "youtube",
  "instagram",
  "facebook",
  "gdrive",
  "ai_llm",
] as const;

export const PUBLISH_PLATFORMS: readonly PublishPlatform[] = [
  "instagram",
  "youtube",
  "facebook",
] as const;

export const DEFAULT_SCHEDULE_RULES = {
  name: "Default Schedule",
  slotsJson: ["12:30", "20:30"] as string[],
  platformsJson: ["instagram", "youtube"] as PublishPlatform[],
  maxHashtags: 5,
  lowercaseTagsOnly: true,
  graceMinutes: 180,
  ytUseNativeSchedule: true,
  active: true,
};

export interface MaskedWorkspaceDto {
  id: string;
  name: string;
  slug: string;
  timezone: string;
  dryRun: boolean;
  hasWebhook: boolean;
  createdAt: Date;
}

export interface MaskedConnectionDto {
  id: string;
  workspaceId: string;
  platform: PlatformType;
  authMode: ConnectionRow["authMode"];
  status: ConnectionRow["status"];
  accountLabel: string;
  externalAccountId: string;
  tokenExpiresAt: Date | null;
  lastError: string | null;
  hasByokAppConfig: boolean;
  updatedAt: Date;
}

export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

export function isValidEmail(value: string): boolean {
  return EMAIL_RE.test(value.trim());
}

export function isValidTimeSlot(value: string): boolean {
  return TIME_RE.test(value);
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

export function isPlatformType(value: unknown): value is PlatformType {
  return typeof value === "string" && (ALL_PLATFORMS as readonly string[]).includes(value);
}

export function isPublishPlatform(value: unknown): value is PublishPlatform {
  return typeof value === "string" && (PUBLISH_PLATFORMS as readonly string[]).includes(value);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export async function readJsonBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = await request.json();
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function maskWorkspace(row: WorkspaceRow): MaskedWorkspaceDto {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    timezone: row.timezone,
    dryRun: row.dryRun,
    hasWebhook: Boolean(row.webhookUrlEncrypted),
    createdAt: row.createdAt,
  };
}

export function maskConnection(row: ConnectionRow): MaskedConnectionDto {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    platform: row.platform,
    authMode: row.authMode,
    status: row.status,
    accountLabel: row.accountLabel,
    externalAccountId: row.externalAccountId,
    tokenExpiresAt: row.tokenExpiresAt,
    lastError: row.lastError,
    hasByokAppConfig: Boolean(row.byokAppConfigEncrypted),
    updatedAt: row.updatedAt,
  };
}

export function isUniqueConstraintError(err: unknown): boolean {
  let current: unknown = err;
  for (let depth = 0; depth < 4 && isRecord(current); depth++) {
    const code = typeof current.code === "string" ? current.code : undefined;
    const message = typeof current.message === "string" ? current.message : "";
    if (code === "23505" || code === "SQLITE_CONSTRAINT_UNIQUE") {
      return true;
    }
    if (/UNIQUE constraint failed/i.test(message)) {
      return true;
    }
    if (code === "SQLITE_CONSTRAINT" && /unique/i.test(message)) {
      return true;
    }
    current = current.cause;
  }
  return false;
}

export function redactText(message: string, secrets: Array<string | undefined>): string {
  let out = message;
  for (const secret of secrets) {
    if (!secret) continue;
    out = out.split(secret).join("[REDACTED]");
    const enc = encodeURIComponent(secret);
    if (enc !== secret) {
      out = out.split(enc).join("[REDACTED]");
    }
  }
  return out;
}
