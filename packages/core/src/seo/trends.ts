import type { RankedTag } from "../db/schema.js";

export type { RankedTag };

export interface MetaTopMediaPost {
  like_count?: number;
  comments_count?: number;
  media_type?: string;
  caption?: string;
}

export interface TrendReport {
  updatedAt: string;
  samplePostsAnalyzed: number;
  seedIds: Record<string, string>;
  tagScores: Record<string, number>;
  rankedTags: RankedTag[];
}

export interface RefreshLiveIgTrendsOptions {
  igUserId: string;
  accessToken: string;
  seedTags?: string[];
  seedIds?: Record<string, string>;
  allowedTags?: string[];
  apiVersion?: string;
  fetchImpl?: typeof fetch;
}

export interface MetaTrendApiErrorDetails {
  status: number;
  code?: number;
  error_subcode?: number;
  type?: string;
  isFatalAuth: boolean;
}

const DEFAULT_GRAPH_API_VERSION = "v22.0";
const DEFAULT_SEED_TAGS = ["reels", "trending", "viral"] as const;
const MAX_LIKES = 100_000;
const MAX_COMMENTS = 5_000;
const COMMENT_WEIGHT = 5;
const VIDEO_MULTIPLIER = 1.5;
const HASHTAG_TOKEN_RE = /#([\p{L}\p{N}_]+)/gu;

export class MetaTrendApiError extends Error {
  readonly status: number;
  readonly code?: number;
  readonly error_subcode?: number;
  readonly type?: string;
  readonly isFatalAuth: boolean;

  constructor(message: string, details: MetaTrendApiErrorDetails) {
    super(message);
    this.name = "MetaTrendApiError";
    this.status = details.status;
    this.code = details.code;
    this.error_subcode = details.error_subcode;
    this.type = details.type;
    this.isFatalAuth = details.isFatalAuth;
  }
}

interface ParsedMetaError {
  code?: number;
  error_subcode?: number;
  type?: string;
  message: string;
}

function normalizeTagKey(raw: string): string {
  return raw
    .trim()
    .replace(/^#+/, "")
    .replace(/[^\p{L}\p{N}_]/gu, "")
    .toLowerCase();
}

function clampMetric(value: number | undefined, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return Math.min(value, max);
}

function toNumericCode(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function redactSecret(text: string, secret: string): string {
  if (!secret) {
    return text;
  }
  let redacted = text.split(secret).join("[REDACTED]");
  const encoded = encodeURIComponent(secret);
  if (encoded !== secret) {
    redacted = redacted.split(encoded).join("[REDACTED]");
  }
  return redacted;
}

function extractMetaError(payload: unknown): ParsedMetaError | undefined {
  if (!isRecord(payload) || !isRecord(payload.error)) {
    return undefined;
  }
  const err = payload.error;
  return {
    code: toNumericCode(err.code),
    error_subcode: toNumericCode(err.error_subcode ?? err.subcode),
    type: typeof err.type === "string" ? err.type : undefined,
    message: typeof err.message === "string" ? err.message : "Meta Graph API request failed",
  };
}

function isFatalMetaAuthError(status: number, err?: ParsedMetaError): boolean {
  if (status === 401 || status === 403) {
    return true;
  }
  if (!err) {
    return false;
  }
  return (
    err.code === 190 ||
    err.code === 102 ||
    err.code === 5258005 ||
    err.error_subcode === 5258005 ||
    /\b5258005\b/.test(err.message)
  );
}

function buildMetaApiError(
  status: number,
  parsed: ParsedMetaError | undefined,
  accessToken: string
): MetaTrendApiError {
  const isFatalAuth = isFatalMetaAuthError(status, parsed);
  const metaParts = [`HTTP ${status}`];
  if (parsed?.code !== undefined) {
    metaParts.push(`code ${parsed.code}`);
  }
  if (parsed?.error_subcode !== undefined) {
    metaParts.push(`subcode ${parsed.error_subcode}`);
  }
  const safeDetail = redactSecret(parsed?.message ?? "Meta Graph API request failed", accessToken);
  return new MetaTrendApiError(`Meta Graph API error (${metaParts.join(", ")}): ${safeDetail}`, {
    status,
    code: parsed?.code,
    error_subcode: parsed?.error_subcode,
    type: parsed?.type,
    isFatalAuth,
  });
}

async function readJsonPayload(response: Response): Promise<unknown> {
  if (typeof response.text === "function") {
    const raw = await response.text();
    if (!raw) {
      return undefined;
    }
    try {
      return JSON.parse(raw);
    } catch {
      return { error: { message: raw } };
    }
  }
  if (typeof response.json === "function") {
    return response.json();
  }
  return undefined;
}

async function fetchMetaGraphJson(
  url: string,
  accessToken: string,
  fetchImpl: typeof fetch
): Promise<{ ok: true; payload: unknown } | { ok: false; error: MetaTrendApiError }> {
  let response: Response;
  try {
    response = await fetchImpl(url);
  } catch (err) {
    const rawMessage = err instanceof Error ? err.message : String(err);
    throw new Error(redactSecret(rawMessage, accessToken));
  }
  const payload = await readJsonPayload(response);
  const parsedError = extractMetaError(payload);

  if (!response.ok || parsedError) {
    const apiError = buildMetaApiError(response.status, parsedError, accessToken);
    if (apiError.isFatalAuth) {
      throw apiError;
    }
    return { ok: false, error: apiError };
  }

  return { ok: true, payload };
}

export function scoreHashtagPosts(
  posts: MetaTopMediaPost[],
  allowedTags?: string[]
): Record<string, number> {
  const allowed =
    allowedTags !== undefined
      ? new Set(allowedTags.map(normalizeTagKey).filter(Boolean))
      : undefined;

  const scores: Record<string, number> = {};

  for (const post of posts) {
    const caption = post.caption ?? "";
    if (!caption) {
      continue;
    }

    const likeCount = clampMetric(post.like_count, MAX_LIKES);
    const commentsCount = clampMetric(post.comments_count, MAX_COMMENTS);
    const isVideo = (post.media_type ?? "").toUpperCase() === "VIDEO";
    const weight =
      (100 + likeCount + commentsCount * COMMENT_WEIGHT) * (isVideo ? VIDEO_MULTIPLIER : 1);

    const seenInPost = new Set<string>();
    HASHTAG_TOKEN_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = HASHTAG_TOKEN_RE.exec(caption)) !== null) {
      const tag = match[1].toLowerCase();
      if (!tag || seenInPost.has(tag)) {
        continue;
      }
      if (allowed !== undefined && !allowed.has(tag)) {
        continue;
      }
      seenInPost.add(tag);
      scores[tag] = (scores[tag] ?? 0) + weight;
    }
  }

  return scores;
}

export async function refreshLiveIgTrends(
  opts: RefreshLiveIgTrendsOptions
): Promise<TrendReport> {
  const igUserId = opts.igUserId.trim();
  const accessToken = opts.accessToken.trim();
  if (!igUserId) {
    throw new Error("igUserId is required to refresh Instagram trends");
  }
  if (!accessToken) {
    throw new Error("accessToken is required to refresh Instagram trends");
  }

  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    throw new Error("No fetch implementation available");
  }

  const apiVersion = (opts.apiVersion ?? DEFAULT_GRAPH_API_VERSION).replace(/^\/+|\/+$/g, "");
  const resolvedSeedIds: Record<string, string> = {};

  if (opts.seedIds) {
    for (const [rawTag, rawId] of Object.entries(opts.seedIds)) {
      const tag = normalizeTagKey(rawTag);
      const id = String(rawId).trim();
      if (tag && id) {
        resolvedSeedIds[tag] = id;
      }
    }
  }

  const initialSeedTags =
    opts.seedTags !== undefined
      ? opts.seedTags
      : Object.keys(resolvedSeedIds).length > 0
        ? []
        : [...DEFAULT_SEED_TAGS];

  const normalizedSeeds = [...new Set(initialSeedTags.map(normalizeTagKey).filter(Boolean))];

  for (const tag of normalizedSeeds) {
    if (resolvedSeedIds[tag]) {
      continue;
    }
    const searchUrl =
      `https://graph.facebook.com/${encodeURIComponent(apiVersion)}/ig_hashtag_search` +
      `?user_id=${encodeURIComponent(igUserId)}` +
      `&q=${encodeURIComponent(tag)}` +
      `&access_token=${encodeURIComponent(accessToken)}`;

    const result = await fetchMetaGraphJson(searchUrl, accessToken, fetchImpl);
    if (!result.ok) {
      continue;
    }
    const data = isRecord(result.payload) && Array.isArray(result.payload.data)
      ? result.payload.data
      : [];
    const firstId = isRecord(data[0]) && data[0].id !== undefined ? String(data[0].id).trim() : "";
    if (firstId) {
      resolvedSeedIds[tag] = firstId;
    }
  }

  const allPosts: MetaTopMediaPost[] = [];
  for (const hashtagId of new Set(Object.values(resolvedSeedIds))) {
    const topMediaUrl =
      `https://graph.facebook.com/${encodeURIComponent(apiVersion)}/${encodeURIComponent(hashtagId)}/top_media` +
      `?user_id=${encodeURIComponent(igUserId)}` +
      `&fields=like_count,comments_count,media_type,caption` +
      `&access_token=${encodeURIComponent(accessToken)}`;

    const result = await fetchMetaGraphJson(topMediaUrl, accessToken, fetchImpl);
    if (!result.ok) {
      continue;
    }
    const data = isRecord(result.payload) && Array.isArray(result.payload.data)
      ? result.payload.data
      : [];
    for (const item of data) {
      if (isRecord(item)) {
        allPosts.push({
          like_count: typeof item.like_count === "number" ? item.like_count : undefined,
          comments_count:
            typeof item.comments_count === "number" ? item.comments_count : undefined,
          media_type: typeof item.media_type === "string" ? item.media_type : undefined,
          caption: typeof item.caption === "string" ? item.caption : undefined,
        });
      }
    }
  }

  const tagScores = scoreHashtagPosts(allPosts, opts.allowedTags);
  const rankedTags: RankedTag[] = Object.entries(tagScores)
    .map(([tag, score]) => ({ tag, score }))
    .sort((a, b) => b.score - a.score || a.tag.localeCompare(b.tag));

  return {
    updatedAt: new Date().toISOString(),
    samplePostsAnalyzed: allPosts.length,
    seedIds: resolvedSeedIds,
    tagScores,
    rankedTags,
  };
}
