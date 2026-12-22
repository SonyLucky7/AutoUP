export type ErrorKind =
  | "RETRY_TRANSIENT"
  | "RETRY_QUOTA_24H"
  | "PAUSE_NEEDS_ACTION"
  | "FAILED_PERMANENT";

export interface ClassifiedError {
  kind: ErrorKind;
  delayMinutes: number;
  errorCode: string;
  actionHint: string;
}

interface NormalizedError {
  status?: number;
  code?: string | number;
  codes: Set<string>;
  subcodes: Set<string>;
  reasons: Set<string>;
  types: Set<string>;
  message: string;
  rawText: string;
}

const BACKOFF_SCHEDULE_MINUTES = [2, 10, 30] as const;

const NETWORK_ERROR_CODES = new Set([
  "ECONNRESET",
  "ETIMEDOUT",
  "ECONNREFUSED",
  "EAI_AGAIN",
  "ENOTFOUND",
]);

const HTTP_STATUS_CODE_FALLBACK = new Set([400, 401, 403, 404, 415, 422, 429]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function toFiniteNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const num = Number(value.trim());
    if (Number.isFinite(num)) {
      return num;
    }
  }
  return undefined;
}

function tryParseJsonObject(text: string): Record<string, unknown> | undefined {
  const trimmed = text.trim();
  if (!trimmed) {
    return undefined;
  }

  const candidate = trimmed.startsWith("{")
    ? trimmed
    : (() => {
        const idx = trimmed.indexOf("{");
        return idx >= 0 ? trimmed.slice(idx) : "";
      })();

  if (!candidate) {
    return undefined;
  }

  try {
    const parsed: unknown = JSON.parse(candidate);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function mergeNormalized(base: NormalizedError, source: Record<string, unknown>): void {
  if (base.status === undefined) {
    base.status = toFiniteNumber(source.status) ?? toFiniteNumber(source.statusCode);
  }
  if (typeof source.code === "string" || typeof source.code === "number") {
    if (base.code === undefined) {
      base.code = source.code;
    }
    base.codes.add(String(source.code));
  }
  const sub = source.error_subcode ?? source.subcode;
  if (typeof sub === "string" || typeof sub === "number") {
    base.subcodes.add(String(sub));
  }
  if (typeof source.reason === "string") {
    base.reasons.add(source.reason.toLowerCase());
  }
  if (typeof source.type === "string") {
    base.types.add(source.type.toLowerCase());
  }
  if (!base.message) {
    if (typeof source.message === "string") {
      base.message = source.message;
    } else if (typeof source.error_description === "string") {
      base.message = source.error_description;
    } else if (typeof source.error_message === "string") {
      base.message = source.error_message;
    }
  }
}

function inspectErrorNode(
  node: unknown,
  normalized: NormalizedError,
  parts: string[],
  visited: Set<unknown>,
  depth: number
): void {
  if (node === null || node === undefined || depth > 4) {
    return;
  }

  if (typeof node === "string") {
    parts.push(node);
    if (!normalized.message) {
      normalized.message = node;
    }
    const parsed = tryParseJsonObject(node);
    if (parsed) {
      inspectErrorNode(parsed, normalized, parts, visited, depth + 1);
    }
    return;
  }

  if (typeof node !== "object") {
    parts.push(String(node));
    return;
  }

  if (visited.has(node)) {
    return;
  }
  visited.add(node);

  if (node instanceof Error) {
    if (node.message) {
      parts.push(node.message);
      if (!normalized.message) {
        normalized.message = node.message;
      }
      const parsed = tryParseJsonObject(node.message);
      if (parsed) {
        inspectErrorNode(parsed, normalized, parts, visited, depth + 1);
      }
    }
    if (node.name && node.name !== "Error") {
      parts.push(node.name);
    }
  }

  const record = node as Record<string, unknown>;
  mergeNormalized(normalized, record);

  if (typeof record.message === "string") {
    parts.push(record.message);
  }
  if (typeof record.error_description === "string") {
    parts.push(record.error_description);
  }
  if (typeof record.error_message === "string") {
    parts.push(record.error_message);
  }
  if (typeof record.reason === "string") {
    parts.push(record.reason);
  }
  if (typeof record.type === "string") {
    parts.push(record.type);
  }
  if (typeof record.code === "string" || typeof record.code === "number") {
    parts.push(String(record.code));
  }
  const sub = record.error_subcode ?? record.subcode;
  if (typeof sub === "string" || typeof sub === "number") {
    parts.push(String(sub));
  }

  if (typeof record.error === "string") {
    const parsedError = tryParseJsonObject(record.error);
    if (parsedError) {
      inspectErrorNode(parsedError, normalized, parts, visited, depth + 1);
    } else {
      parts.push(record.error);
      normalized.reasons.add(record.error.toLowerCase());
      if (!normalized.message) {
        normalized.message = record.error;
      }
    }
  } else if (isRecord(record.error)) {
    inspectErrorNode(record.error, normalized, parts, visited, depth + 1);
  }
  if (Array.isArray(record.errors)) {
    for (const entry of record.errors) {
      inspectErrorNode(entry, normalized, parts, visited, depth + 1);
    }
  }
  if (isRecord(record.data)) {
    inspectErrorNode(record.data, normalized, parts, visited, depth + 1);
  }
  if (isRecord(record.response)) {
    inspectErrorNode(record.response, normalized, parts, visited, depth + 1);
  }
  if ("cause" in record && record.cause !== undefined) {
    inspectErrorNode(record.cause, normalized, parts, visited, depth + 1);
  }
}

function normalizeError(err: unknown): NormalizedError {
  const normalized: NormalizedError = {
    codes: new Set<string>(),
    subcodes: new Set<string>(),
    reasons: new Set<string>(),
    types: new Set<string>(),
    message: "",
    rawText: "",
  };
  const parts: string[] = [];
  inspectErrorNode(err, normalized, parts, new Set<unknown>(), 0);
  normalized.rawText = parts.join(" ");
  return normalized;
}

function extractHttp5xxStatus(normalized: NormalizedError, effectiveStatus?: number): number | undefined {
  if (effectiveStatus !== undefined && effectiveStatus >= 500 && effectiveStatus <= 599) {
    return effectiveStatus;
  }

  const httpMatch = /\bHTTP(?:\/\d(?:\.\d)?)?\s*(5\d{2})\b/i.exec(normalized.rawText);
  if (httpMatch) {
    return Number(httpMatch[1]);
  }

  const statusMatch = /\bstatus(?:\s*code)?\s*[:=]?\s*(5\d{2})\b/i.exec(normalized.rawText);
  if (statusMatch) {
    return Number(statusMatch[1]);
  }

  const phraseMatch = /\b(500|502|503|504)\s+(?:internal server error|bad gateway|service unavailable|gateway timeout)\b/i.exec(
    normalized.rawText
  );
  if (phraseMatch) {
    return Number(phraseMatch[1]);
  }

  return undefined;
}

function extractNetworkCode(normalized: NormalizedError): string | undefined {
  for (const code of normalized.codes) {
    const codeUpper = code.toUpperCase();
    if (NETWORK_ERROR_CODES.has(codeUpper) || codeUpper.startsWith("UND_ERR_")) {
      return codeUpper;
    }
  }

  const match = /\b(ECONNRESET|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|UND_ERR_[A-Z_]+)\b/i.exec(
    normalized.rawText
  );
  return match ? match[1].toUpperCase() : undefined;
}

function findFallbackHttpStatus(codes: Set<string>): number | undefined {
  for (const code of codes) {
    const num = toFiniteNumber(code);
    if (num !== undefined && (HTTP_STATUS_CODE_FALLBACK.has(num) || (num >= 500 && num <= 599))) {
      return num;
    }
  }
  return undefined;
}

export function retryBackoffMinutes(attempt = 0): number {
  if (!Number.isFinite(attempt) || attempt <= 0) {
    return BACKOFF_SCHEDULE_MINUTES[0];
  }
  const index = Math.min(Math.floor(attempt), BACKOFF_SCHEDULE_MINUTES.length - 1);
  return BACKOFF_SCHEDULE_MINUTES[index];
}

export function classifyPublishError(err: unknown, attempt = 0): ClassifiedError {
  const normalized = normalizeError(err);
  const text = normalized.rawText;
  const codeStr = normalized.code !== undefined ? String(normalized.code) : "";
  const effectiveStatus = normalized.status ?? findFallbackHttpStatus(normalized.codes);

  // 1. Meta security checkpoint (must precede generic auth/HTTP 400 checks).
  if (
    normalized.subcodes.has("5258005") ||
    normalized.codes.has("5258005") ||
    /\b5258005\b/.test(text)
  ) {
    return {
      kind: "PAUSE_NEEDS_ACTION",
      delayMinutes: 0,
      errorCode: "META_SECURITY_CHECKPOINT_5258005",
      actionHint:
        "Complete the Meta security checkpoint restoration for this account or Page, then reconnect it and resume paused jobs.",
    };
  }

  // 2. YouTube upload / daily quota exhaustion (must precede HTTP 400/403 checks).
  if (normalized.reasons.has("uploadlimitexceeded") || /\buploadlimitexceeded\b/i.test(text)) {
    return {
      kind: "RETRY_QUOTA_24H",
      delayMinutes: 1440,
      errorCode: "YT_UPLOAD_LIMIT_EXCEEDED",
      actionHint:
        "YouTube upload limit exceeded. Job paused for 24 hours and will retry automatically after the quota window resets.",
    };
  }
  if (normalized.reasons.has("quotaexceeded") || /\bquotaexceeded\b/i.test(text)) {
    return {
      kind: "RETRY_QUOTA_24H",
      delayMinutes: 1440,
      errorCode: "YT_QUOTA_EXCEEDED",
      actionHint:
        "YouTube API daily quota exceeded. Job paused for 24 hours and will retry automatically after quota resets.",
    };
  }

  // 3. Auth, OAuth expiry/revocation, missing permissions, and HTTP 401/403.
  const hasCode190 = normalized.codes.has("190");
  const hasCode102 = normalized.codes.has("102");
  const hasInvalidGrant = normalized.reasons.has("invalid_grant") || /\binvalid_grant\b/i.test(text);
  const hasPagesPermissionIssue = /\bpages_manage_posts\b/i.test(text);
  const hasAuthText =
    /\b(session has expired|access token.*(?:expired|invalid|revoked)|oauth\s*token.*(?:expired|invalid|revoked)|token has been expired|invalid oauth|error validating access token|missing.*permission|insufficient permission|permissions? error|unauthorized|unauthenticated)\b/i.test(
      text
    );
  const isAuthOAuthException =
    normalized.types.has("oauthexception") &&
    (hasCode190 ||
      hasCode102 ||
      normalized.codes.has("10") ||
      normalized.codes.has("200") ||
      hasAuthText);

  if (
    hasCode190 ||
    hasCode102 ||
    hasInvalidGrant ||
    hasPagesPermissionIssue ||
    isAuthOAuthException ||
    hasAuthText ||
    effectiveStatus === 401 ||
    effectiveStatus === 403
  ) {
    const errorCode = hasCode190
      ? "META_AUTH_190"
      : hasCode102
        ? "META_AUTH_102"
        : hasInvalidGrant
          ? "OAUTH_INVALID_GRANT"
          : hasPagesPermissionIssue
            ? "META_MISSING_PERMISSION"
            : effectiveStatus === 401
              ? "HTTP_401"
              : effectiveStatus === 403
                ? "HTTP_403"
                : "AUTH_NEEDS_ACTION";

    return {
      kind: "PAUSE_NEEDS_ACTION",
      delayMinutes: 0,
      errorCode,
      actionHint:
        "Platform credentials expired, were revoked, or lack required permissions. Reconnect the account and resume paused jobs.",
    };
  }

  // 4. Transient Meta processing errors, tunnel readiness timeouts, HTTP 429/5xx, and network failures.
  const backoff = retryBackoffMinutes(attempt);

  if (
    normalized.codes.has("2207077") ||
    normalized.subcodes.has("2207077") ||
    /\b2207077\b/.test(text)
  ) {
    return {
      kind: "RETRY_TRANSIENT",
      delayMinutes: backoff,
      errorCode: "META_MEDIA_2207077",
      actionHint: "Meta could not fetch or process the media temporarily. Will retry automatically.",
    };
  }
  if (/processingfailederror/i.test(text)) {
    return {
      kind: "RETRY_TRANSIENT",
      delayMinutes: backoff,
      errorCode: "META_PROCESSING_FAILED",
      actionHint: "Media container processing failed transiently on Meta. Will retry automatically.",
    };
  }
  if (/tunnel.*(?:readiness|ready|timeout|timed out|unavailable|unreachable)/i.test(text)) {
    return {
      kind: "RETRY_TRANSIENT",
      delayMinutes: backoff,
      errorCode: "TUNNEL_READINESS_TIMEOUT",
      actionHint: "Temporary media delivery tunnel was not ready in time. Will retry automatically.",
    };
  }
  if (
    effectiveStatus === 429 ||
    /\bHTTP(?:\/\d(?:\.\d)?)?\s*429\b/i.test(text) ||
    /\bstatus(?:\s*code)?\s*[:=]?\s*429\b/i.test(text) ||
    /\btoo many requests\b/i.test(text)
  ) {
    return {
      kind: "RETRY_TRANSIENT",
      delayMinutes: backoff,
      errorCode: "HTTP_429",
      actionHint: "Platform rate limit encountered. Will retry automatically after backoff.",
    };
  }

  const status5xx = extractHttp5xxStatus(normalized, effectiveStatus);
  if (status5xx !== undefined) {
    return {
      kind: "RETRY_TRANSIENT",
      delayMinutes: backoff,
      errorCode: `HTTP_${status5xx}`,
      actionHint: `Upstream platform returned HTTP ${status5xx}. Will retry automatically after backoff.`,
    };
  }

  const networkCode = extractNetworkCode(normalized);
  if (
    networkCode !== undefined ||
    /\b(fetch failed|network error|network timeout|socket hang up|timed out|timeout|temporarily unavailable|service unavailable|bad gateway|gateway timeout)\b/i.test(
      text
    )
  ) {
    return {
      kind: "RETRY_TRANSIENT",
      delayMinutes: backoff,
      errorCode: networkCode ?? "TRANSIENT_NETWORK_ERROR",
      actionHint: "Temporary network or upstream timeout occurred. Will retry automatically after backoff.",
    };
  }

  // 5. Non-retriable validation, media format, missing asset, and unknown errors.
  const errorCode =
    effectiveStatus === 400 ||
    effectiveStatus === 404 ||
    effectiveStatus === 415 ||
    effectiveStatus === 422
      ? `HTTP_${effectiveStatus}`
      : codeStr
        ? `ERR_${codeStr.toUpperCase()}`
        : "FAILED_PERMANENT";

  return {
    kind: "FAILED_PERMANENT",
    delayMinutes: 0,
    errorCode,
    actionHint:
      "Non-retriable validation, media, or configuration error. Inspect the job log and asset metadata before requeueing.",
  };
}
