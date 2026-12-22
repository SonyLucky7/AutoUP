import type { PublishLogLevel, PublishLogStep, PublishPlatform } from "../db/schema.js";
import type { ValidateHashtagsOptions } from "../seo/generator.js";

export type TargetPlatform = PublishPlatform;

export const DEFAULT_GRAPH_API_BASE_URL = "https://graph.facebook.com";
export const DEFAULT_GRAPH_API_VERSION = "v22.0";
export const DEFAULT_INSTAGRAM_HASHTAG_RULE: ValidateHashtagsOptions = {
  maxHashtags: 5,
  lowercaseOnly: true,
  exactCount: true,
};

export interface PublishMedia {
  filename: string;
  mimeType: string;
  bytesSize: number;
  publicHttpsUrl?: string;
  getBody: () => Promise<Uint8Array | ReadableStream<Uint8Array>>;
}

export interface PublishCredentials {
  accessToken?: string;
  igUserId?: string;
  pageId?: string;
  pageAccessToken?: string;
  graphApiVersion?: string;
}

export type PublishLogCallback = (
  step: PublishLogStep,
  level: PublishLogLevel,
  message: string,
  meta?: Record<string, unknown>
) => void | Promise<void>;

export interface PublishContext {
  platform: TargetPlatform;
  jobId?: string;
  caption: string;
  title?: string;
  description?: string;
  tags?: string[];
  categoryId?: string;
  scheduledAt?: Date | string;
  useNativeSchedule?: boolean;
  playlistId?: string;
  hashtagRule?: ValidateHashtagsOptions;
  media: PublishMedia;
  credentials: PublishCredentials;
  onLog?: PublishLogCallback;
}

export interface PublishOutcome {
  externalId: string;
  permalink: string;
  simulated: boolean;
}

export interface AdapterDeps {
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  graphApiBaseUrl?: string;
  graphApiVersion?: string;
  pollIntervalMs?: number;
  maxPollAttempts?: number;
}

export interface PlatformAdapter {
  platform: TargetPlatform;
  publish(ctx: PublishContext): Promise<PublishOutcome>;
}

export interface PlatformApiErrorInit {
  status: number;
  code?: number | string;
  error_subcode?: number | string;
  reason?: string;
  type?: string;
  message: string;
  secrets?: string[];
}

const SENSITIVE_QUERY_PARAM_RE =
  /(^|[?&;\s"'])(access_token|fb_exchange_token|appsecret_proof|x-amz-signature|x-amz-security-token|sig|signature)=([^&#\s"'<>)]+)/gi;

export function redactSecrets(text: string, secrets: string[]): string {
  let sanitized = text;
  for (const secret of secrets) {
    if (!secret) {
      continue;
    }
    const candidates = new Set<string>([
      secret,
      encodeURIComponent(secret),
      secret.replaceAll("/", "\\/"),
      encodeURIComponent(secret).replaceAll("/", "\\/"),
    ]);
    for (const candidate of candidates) {
      if (candidate) {
        sanitized = sanitized.split(candidate).join("[REDACTED]");
      }
    }
  }
  return sanitized.replace(SENSITIVE_QUERY_PARAM_RE, "$1$2=[REDACTED]");
}

export class PlatformApiError extends Error {
  readonly status: number;
  readonly code?: number | string;
  readonly error_subcode?: number | string;
  readonly reason?: string;
  readonly type?: string;

  constructor(init: PlatformApiErrorInit) {
    const secrets = init.secrets ?? [];
    super(redactSecrets(init.message, secrets));
    this.name = "PlatformApiError";
    this.status = init.status;
    this.code = typeof init.code === "string" ? redactSecrets(init.code, secrets) : init.code;
    this.error_subcode =
      typeof init.error_subcode === "string"
        ? redactSecrets(init.error_subcode, secrets)
        : init.error_subcode;
    this.reason = init.reason !== undefined ? redactSecrets(init.reason, secrets) : undefined;
    this.type = init.type !== undefined ? redactSecrets(init.type, secrets) : undefined;
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function parseJsonObject(text: string): Record<string, unknown> | undefined {
  const trimmed = text.trim();
  if (!trimmed) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export function toCodeValue(value: unknown): number | string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim()) {
    return value.trim();
  }
  return undefined;
}

export function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function buildGraphBase(deps: AdapterDeps, credentials: PublishCredentials): string {
  const baseUrl = (deps.graphApiBaseUrl ?? DEFAULT_GRAPH_API_BASE_URL).replace(/\/+$/, "");
  const version = (credentials.graphApiVersion ?? deps.graphApiVersion ?? DEFAULT_GRAPH_API_VERSION)
    .trim()
    .replace(/^\/+|\/+$/g, "");
  return `${baseUrl}/${version}`;
}

export function assertHttpsUrl(rawUrl: string, label: string, secrets: string[]): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new PlatformApiError({
      status: 502,
      message: `Invalid ${label} URL returned by platform`,
      secrets,
    });
  }
  if (parsed.protocol !== "https:") {
    throw new PlatformApiError({
      status: 502,
      message: `${label} URL must use https:`,
      secrets,
    });
  }
  return parsed.toString();
}

export function toBodyInit(body: Uint8Array | ReadableStream<Uint8Array>): BodyInit {
  if (body instanceof Uint8Array) {
    if (body.buffer instanceof ArrayBuffer) {
      return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
    }
    return new Uint8Array(body);
  }
  return body;
}

export function buildBinaryRequestInit(
  method: "POST" | "PUT",
  headers: Record<string, string>,
  body: Uint8Array | ReadableStream<Uint8Array>
): RequestInit {
  const bodyInit = toBodyInit(body);
  if (body instanceof ReadableStream) {
    // Node fetch (undici) requires duplex: "half" when streaming request bodies.
    return { method, headers, body: bodyInit, duplex: "half" } as RequestInit;
  }
  return { method, headers, body: bodyInit };
}

function toNormalizedNetworkError(
  err: unknown,
  prefix: string,
  secrets: string[]
): PlatformApiError {
  if (err instanceof PlatformApiError) {
    return new PlatformApiError({
      status: err.status,
      code: err.code,
      error_subcode: err.error_subcode,
      reason: err.reason,
      type: err.type,
      message: err.message,
      secrets,
    });
  }
  const errRecord = isRecord(err) ? err : undefined;
  const causeRecord = errRecord && isRecord(errRecord.cause) ? errRecord.cause : undefined;
  const code = toCodeValue(errRecord?.code) ?? toCodeValue(causeRecord?.code);
  const message =
    err instanceof Error ? err.message : typeof err === "string" ? err : prefix;
  return new PlatformApiError({
    status: 0,
    code,
    message: `${prefix}: ${message}`,
    secrets,
  });
}

export async function safeFetch(
  fetchImpl: typeof fetch,
  input: string,
  init: RequestInit,
  secrets: string[]
): Promise<Response> {
  try {
    return await fetchImpl(input, init);
  } catch (err) {
    throw toNormalizedNetworkError(err, "Network request failed", secrets);
  }
}

export async function safeReadText(res: Response, secrets: string[]): Promise<string> {
  try {
    return await res.text();
  } catch (err) {
    throw toNormalizedNetworkError(err, "Network response read failed", secrets);
  }
}

export function parseMetaApiError(
  status: number,
  rawBody: string,
  secrets: string[],
  fallbackMessage = `Meta Graph API returned HTTP ${status}`
): PlatformApiError {
  const parsed = parseJsonObject(rawBody);
  const errorObj = parsed && isRecord(parsed.error) ? parsed.error : undefined;

  const code = toCodeValue(errorObj?.code);
  const errorSubcode = toCodeValue(errorObj?.error_subcode ?? errorObj?.subcode);
  const type = typeof errorObj?.type === "string" ? errorObj.type : undefined;
  const message =
    typeof errorObj?.message === "string" && errorObj.message.trim()
      ? errorObj.message.trim()
      : rawBody.trim() || fallbackMessage;

  return new PlatformApiError({
    status,
    code,
    error_subcode: errorSubcode,
    type,
    message,
    secrets,
  });
}

export async function emitPublishLog(
  ctx: PublishContext,
  step: PublishLogStep,
  level: PublishLogLevel,
  message: string,
  secrets: string[],
  meta?: Record<string, unknown>
): Promise<void> {
  if (!ctx.onLog) {
    return;
  }
  await ctx.onLog(step, level, redactSecrets(message, secrets), meta);
}
