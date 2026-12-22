import type { PublishPlatform } from "../db/schema.js";
import type { TrendReport } from "./trends.js";

export interface ValidateHashtagsOptions {
  maxHashtags: number;
  lowercaseOnly: boolean;
  exactCount?: boolean;
}

export interface SeoRuleOptions {
  maxHashtags?: number;
  lowercaseTagsOnly?: boolean;
  igKeywordTemplate?: string | null;
}

export interface SeoAiConfig {
  provider: "openai" | "gemini";
  apiKey: string;
  model?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

export interface SeoGenerateInput {
  platform: PublishPlatform;
  filename: string;
  title?: string | null;
  description?: string | null;
  existingTags?: string[] | string | null;
  featuredSubjects?: string[] | string | null;
  category?: string | null;
  orderIndex?: number;
  trendReport?: TrendReport | null;
  rule?: SeoRuleOptions;
  aiConfig?: SeoAiConfig | null;
}

export interface GeneratedSeo {
  platform: PublishPlatform;
  title: string;
  caption: string;
  description: string;
  hashtags: string[];
  tags: string[];
  usedAi: boolean;
}

const DEFAULT_MAX_HASHTAGS = 5;
const YOUTUBE_MAX_TITLE_LENGTH = 100;
const SHORTS_SUFFIX = " #shorts";
const DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1";
const DEFAULT_OPENAI_MODEL = "gpt-4o-mini";
const DEFAULT_GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";
const DEFAULT_GEMINI_MODEL = "gemini-2.0-flash";

const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "at",
  "by",
  "for",
  "from",
  "in",
  "into",
  "of",
  "on",
  "or",
  "the",
  "to",
  "vs",
  "with",
]);

const CTA_LINES = [
  "Save this and share it with someone who needs to see it.",
  "Follow for daily clips and drop your pick in the comments.",
  "Send this to a friend and tell us what you want next.",
] as const;

const FALLBACK_TAGS_SOCIAL = [
  "reels",
  "viral",
  "trending",
  "explore",
  "shorts",
  "fyp",
  "video",
] as const;

const FALLBACK_TAGS_YOUTUBE = [
  "shorts",
  "viral",
  "trending",
  "video",
  "explore",
  "fyp",
] as const;

const HASHTAG_PARSE_RE = /#\S+/g;

export function validateHashtags(caption: string, opts: ValidateHashtagsOptions): string[] {
  if (!Number.isInteger(opts.maxHashtags) || opts.maxHashtags < 0) {
    throw new RangeError(`maxHashtags must be a non-negative integer, got ${opts.maxHashtags}`);
  }

  const tags = caption.match(HASHTAG_PARSE_RE) ?? [];

  if (opts.exactCount && tags.length !== opts.maxHashtags) {
    throw new Error(`Expected exactly ${opts.maxHashtags} hashtags, found ${tags.length}`);
  }
  if (tags.length > opts.maxHashtags) {
    throw new Error(`Expected at most ${opts.maxHashtags} hashtags, found ${tags.length}`);
  }
  if (opts.lowercaseOnly) {
    for (const tag of tags) {
      if (tag !== tag.toLowerCase()) {
        throw new Error(`Hashtag must be strictly lowercase: ${tag}`);
      }
    }
  }

  return tags;
}

function splitListInput(value?: string[] | string | null): string[] {
  if (!value) {
    return [];
  }
  if (Array.isArray(value)) {
    return value.map((item) => item.trim()).filter(Boolean);
  }
  return value
    .split(/[,;|]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function normalizeTagToken(raw: string, lowercaseOnly: boolean): string {
  const cleaned = raw
    .trim()
    .replace(/^#+/, "")
    .replace(/[^\p{L}\p{N}_]/gu, "");
  if (!cleaned) {
    return "";
  }
  return lowercaseOnly ? cleaned.toLowerCase() : cleaned;
}

function humanizeFilename(filename: string): string {
  const base = filename.split(/[/\\]/).pop() ?? filename;
  const withoutExt = base.replace(/\.[^.]+$/, "");
  const withoutPrefix = withoutExt.replace(/^\d+[\s._-]+/, "");
  const spaced = withoutPrefix
    .replace(/[._-]+/g, " ")
    .replace(/([a-z0-9])([A-Z][a-z])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim();
  return spaced || withoutExt.trim() || "Featured Clip";
}

function stripHashtags(text: string): string {
  return text
    .replace(/#\S+/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}

function stripHashSymbols(text: string): string {
  return text.replace(/#/g, "").replace(/[ \t]{2,}/g, " ").trim();
}

function extractStemWords(text: string): string[] {
  return text
    .split(/[^\p{L}\p{N}]+/u)
    .map((word) => word.trim())
    .filter((word) => word.length >= 3 && !STOP_WORDS.has(word.toLowerCase()));
}

function isHighSurrogate(codeUnit: number): boolean {
  return codeUnit >= 0xd800 && codeUnit <= 0xdbff;
}

function sliceSafeCodeUnits(text: string, maxLength: number): string {
  if (text.length <= maxLength) {
    return text;
  }
  let end = maxLength;
  if (end > 0 && isHighSurrogate(text.charCodeAt(end - 1))) {
    end -= 1;
  }
  return text.slice(0, end);
}

function truncateCleanly(text: string, maxLength: number): string {
  if (maxLength <= 0) {
    return "";
  }
  if (text.length <= maxLength) {
    return text;
  }

  const sliced = sliceSafeCodeUnits(text, maxLength);
  const nextCharCode = text.charCodeAt(sliced.length);
  const endsAtWordBoundary = /\s/.test(text[sliced.length] ?? "") || Number.isNaN(nextCharCode);

  let result = sliced;
  if (!endsAtWordBoundary) {
    const lastSpace = sliced.lastIndexOf(" ");
    if (lastSpace > 0) {
      result = sliced.slice(0, lastSpace);
    }
  }

  return result.replace(/[\s\-:|,;—–]+$/u, "").trim();
}

function clampYouTubeTitle(rawTitle: string, maxLen = YOUTUBE_MAX_TITLE_LENGTH): string {
  const normalized = rawTitle.replace(/\s+/g, " ").trim();
  const hasShorts = /#shorts\b/i.test(normalized);

  if (hasShorts && normalized.length <= maxLen) {
    return normalized;
  }

  const base = normalized.replace(/#shorts\b/gi, "").replace(/\s+/g, " ").trim();
  const budget = maxLen - SHORTS_SUFFIX.length;
  const truncated = truncateCleanly(base, budget);
  if (!truncated) {
    return "#shorts";
  }
  return `${truncated}${SHORTS_SUFFIX}`;
}

function collectCandidateTags(
  input: SeoGenerateInput,
  cleanTitle: string,
  subjects: string[],
  lowercaseOnly: boolean,
  maxHashtags: number
): string[] {
  const result: string[] = [];
  const seen = new Set<string>();

  const push = (raw: string): void => {
    if (result.length >= maxHashtags) {
      return;
    }
    const token = normalizeTagToken(raw, lowercaseOnly);
    if (!token) {
      return;
    }
    const key = token.toLowerCase();
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    result.push(token);
  };

  if (input.platform === "youtube" && !splitListInput(input.existingTags).length) {
    push("shorts");
  }

  for (const tag of splitListInput(input.existingTags)) {
    push(tag);
  }
  for (const subject of subjects) {
    push(subject);
  }
  for (const ranked of input.trendReport?.rankedTags ?? []) {
    push(ranked.tag);
  }
  if (input.category) {
    push(input.category);
  }
  const stemWords = extractStemWords(cleanTitle);
  const compactTitle = normalizeTagToken(cleanTitle, lowercaseOnly);
  if (stemWords.length === 2 && compactTitle.length <= 24) {
    push(compactTitle);
  }
  for (const word of stemWords) {
    push(word);
  }

  const fallbacks = input.platform === "youtube" ? FALLBACK_TAGS_YOUTUBE : FALLBACK_TAGS_SOCIAL;
  for (const fallback of fallbacks) {
    push(fallback);
  }

  if (input.platform === "youtube" && maxHashtags > 0 && !seen.has("shorts")) {
    const shortsTag = "shorts";
    if (result.length >= maxHashtags) {
      result[result.length - 1] = shortsTag;
    } else {
      result.push(shortsTag);
    }
  }

  return result;
}

function renderKeywordTemplate(
  template: string,
  values: {
    title: string;
    subjects: string[];
    category: string;
    index: number;
    filename: string;
  }
): string {
  const subjectsText = values.subjects.join(", ") || values.title;
  const rendered = template
    .replaceAll("{title}", values.title)
    .replaceAll("{subjects}", subjectsText)
    .replaceAll("{subject}", values.subjects[0] ?? values.title)
    .replaceAll("{category}", values.category || "shorts")
    .replaceAll("{index}", String(values.index))
    .replaceAll("{filename}", values.filename);
  return stripHashtags(rendered);
}

function buildCaption(lines: string[], hashtags: string[]): string {
  const bodyLines = lines.map((line) => line.trim()).filter(Boolean);
  if (hashtags.length > 0) {
    bodyLines.push(hashtags.join(" "));
  }
  return bodyLines.join("\n\n");
}

function buildDeterministicSeo(input: SeoGenerateInput): GeneratedSeo {
  const maxHashtags = input.rule?.maxHashtags ?? DEFAULT_MAX_HASHTAGS;
  const lowercaseOnly = input.rule?.lowercaseTagsOnly ?? true;
  if (!Number.isInteger(maxHashtags) || maxHashtags < 0) {
    throw new RangeError(`maxHashtags must be a non-negative integer, got ${maxHashtags}`);
  }

  const rawSubjects = splitListInput(input.featuredSubjects);
  const subjects = rawSubjects.map(stripHashSymbols).filter(Boolean);
  const category = input.category ? stripHashSymbols(input.category) : "";
  const orderIndex = input.orderIndex ?? 0;
  const rawTitle = input.title?.trim() || humanizeFilename(input.filename);
  const cleanBaseTitle = stripHashtags(rawTitle) || humanizeFilename(input.filename);
  const cta = CTA_LINES[Math.abs(orderIndex) % CTA_LINES.length];

  const tags = collectCandidateTags(input, cleanBaseTitle, rawSubjects, lowercaseOnly, maxHashtags);
  const hashtags = tags.map((tag) => `#${tag}`);

  if (input.platform === "youtube") {
    const title = clampYouTubeTitle(rawTitle, YOUTUBE_MAX_TITLE_LENGTH);
    const bodyLines: string[] = [];
    if (input.description?.trim()) {
      bodyLines.push(stripHashtags(input.description.trim()));
    } else {
      bodyLines.push(
        subjects.length > 0
          ? `${cleanBaseTitle} featuring ${subjects.join(", ")}.`
          : `${cleanBaseTitle}.`
      );
    }
    if (subjects.length > 0 && !bodyLines[0].toLowerCase().includes(subjects[0].toLowerCase())) {
      bodyLines.push(`Featured: ${subjects.join(", ")}${category ? ` | ${category}` : ""}`);
    }
    bodyLines.push(cta);

    const description = buildCaption(bodyLines, hashtags);
    validateHashtags(description, { maxHashtags, lowercaseOnly });
    return {
      platform: "youtube",
      title,
      caption: description,
      description,
      hashtags,
      tags,
      usedAi: false,
    };
  }

  const leadLine =
    input.platform === "instagram" && input.rule?.igKeywordTemplate?.trim()
      ? renderKeywordTemplate(input.rule.igKeywordTemplate, {
          title: cleanBaseTitle,
          subjects,
          category,
          index: orderIndex,
          filename: input.filename,
        })
      : subjects.length > 0
        ? `${cleanBaseTitle} featuring ${subjects.join(", ")}${category ? ` — ${category}` : ""}.`
        : `${cleanBaseTitle}${category ? ` — ${category}` : ""}.`;

  const descriptionLine = input.description?.trim() ? stripHashtags(input.description.trim()) : "";
  const caption = buildCaption([leadLine, descriptionLine, cta], hashtags);

  validateHashtags(caption, {
    maxHashtags,
    lowercaseOnly,
    exactCount: input.platform === "instagram",
  });

  return {
    platform: input.platform,
    title: cleanBaseTitle,
    caption,
    description: caption,
    hashtags,
    tags,
    usedAi: false,
  };
}

interface AiDraftResponse {
  title?: unknown;
  caption?: unknown;
  description?: unknown;
  hashtags?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function extractJsonObject(text: string): AiDraftResponse | undefined {
  const trimmed = text.trim();
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
  if (!unfenced) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(unfenced);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function buildAiPrompt(input: SeoGenerateInput, maxHashtags: number, lowercaseOnly: boolean): string {
  const topTrends = (input.trendReport?.rankedTags ?? []).slice(0, 10).map((t) => t.tag);
  return JSON.stringify({
    task: "Generate high-retention social video SEO metadata as strict JSON only.",
    schema: {
      title: "string",
      caption: "string (no hashtags inside caption text)",
      description: "string (no hashtags inside description text)",
      hashtags: `array of ${maxHashtags} hashtag strings`,
    },
    rules: {
      platform: input.platform,
      maxHashtags,
      exactHashtags: input.platform === "instagram",
      lowercaseTagsOnly: lowercaseOnly,
      youtubeMaxTitleLength: input.platform === "youtube" ? YOUTUBE_MAX_TITLE_LENGTH : undefined,
      requireShortsTag: input.platform === "youtube",
    },
    context: {
      filename: input.filename,
      title: input.title ?? null,
      description: input.description ?? null,
      existingTags: splitListInput(input.existingTags),
      featuredSubjects: splitListInput(input.featuredSubjects),
      category: input.category ?? null,
      topTrendTags: topTrends,
    },
  });
}

async function requestAiDraft(
  aiConfig: SeoAiConfig,
  prompt: string
): Promise<AiDraftResponse | undefined> {
  const fetchImpl = aiConfig.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    return undefined;
  }

  let response: Response;
  if (aiConfig.provider === "openai") {
    const baseUrl = (aiConfig.baseUrl ?? DEFAULT_OPENAI_BASE_URL).replace(/\/+$/, "");
    response = await fetchImpl(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${aiConfig.apiKey}`,
      },
      body: JSON.stringify({
        model: aiConfig.model ?? DEFAULT_OPENAI_MODEL,
        temperature: 0.7,
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content: "Return strict JSON only with keys title, caption, description, hashtags.",
          },
          { role: "user", content: prompt },
        ],
      }),
    });
  } else {
    const baseUrl = (aiConfig.baseUrl ?? DEFAULT_GEMINI_BASE_URL).replace(/\/+$/, "");
    const model = aiConfig.model ?? DEFAULT_GEMINI_MODEL;
    response = await fetchImpl(`${baseUrl}/models/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-goog-api-key": aiConfig.apiKey,
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          responseMimeType: "application/json",
          temperature: 0.7,
        },
      }),
    });
  }

  if (!response.ok) {
    return undefined;
  }

  const data: unknown = await response.json();
  if (!isRecord(data)) {
    return undefined;
  }

  if (aiConfig.provider === "openai") {
    const choices = Array.isArray(data.choices) ? data.choices : [];
    const first = isRecord(choices[0]) ? choices[0] : undefined;
    const message = first && isRecord(first.message) ? first.message : undefined;
    return typeof message?.content === "string" ? extractJsonObject(message.content) : undefined;
  }

  const candidates = Array.isArray(data.candidates) ? data.candidates : [];
  const firstCandidate = isRecord(candidates[0]) ? candidates[0] : undefined;
  const content =
    firstCandidate && isRecord(firstCandidate.content) ? firstCandidate.content : undefined;
  const parts = content && Array.isArray(content.parts) ? content.parts : [];
  const firstPart = isRecord(parts[0]) ? parts[0] : undefined;
  return typeof firstPart?.text === "string" ? extractJsonObject(firstPart.text) : undefined;
}

function finalizeAiDraft(
  draft: AiDraftResponse,
  input: SeoGenerateInput,
  fallback: GeneratedSeo,
  maxHashtags: number,
  lowercaseOnly: boolean
): GeneratedSeo | undefined {
  const rawTagList = Array.isArray(draft.hashtags)
    ? draft.hashtags.filter((item): item is string => typeof item === "string")
    : typeof draft.caption === "string"
      ? draft.caption.match(HASHTAG_PARSE_RE) ?? []
      : [];

  const normalizedTags: string[] = [];
  const seen = new Set<string>();
  for (const rawTag of rawTagList) {
    const token = normalizeTagToken(rawTag, lowercaseOnly);
    if (!token) {
      continue;
    }
    const key = token.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    normalizedTags.push(token);
  }

  const hashtags = normalizedTags.map((tag) => `#${tag}`);
  const rawCaption = typeof draft.caption === "string" ? stripHashtags(draft.caption) : "";
  const rawDescription =
    typeof draft.description === "string" ? stripHashtags(draft.description) : "";

  const bodyText = rawCaption || rawDescription || stripHashtags(fallback.caption);
  const finalCaption = buildCaption([bodyText], hashtags);

  // Enforce the exact same validateHashtags guard; out-of-bounds AI responses trigger fallback.
  validateHashtags(finalCaption, {
    maxHashtags,
    lowercaseOnly,
    exactCount: input.platform === "instagram",
  });

  if (input.platform === "youtube") {
    const rawTitle = typeof draft.title === "string" && draft.title.trim()
      ? draft.title
      : fallback.title;
    const title = clampYouTubeTitle(rawTitle, YOUTUBE_MAX_TITLE_LENGTH);
    const descriptionBody = rawDescription || rawCaption || stripHashtags(fallback.description);
    const description = buildCaption([descriptionBody], hashtags);
    return {
      platform: "youtube",
      title,
      caption: description,
      description,
      hashtags,
      tags: normalizedTags,
      usedAi: true,
    };
  }

  const title =
    typeof draft.title === "string" && draft.title.trim()
      ? stripHashtags(draft.title)
      : fallback.title;
  return {
    platform: input.platform,
    title,
    caption: finalCaption,
    description: finalCaption,
    hashtags,
    tags: normalizedTags,
    usedAi: true,
  };
}

export async function generatePlatformSeo(input: SeoGenerateInput): Promise<GeneratedSeo> {
  const maxHashtags = input.rule?.maxHashtags ?? DEFAULT_MAX_HASHTAGS;
  const lowercaseOnly = input.rule?.lowercaseTagsOnly ?? true;
  const deterministic = buildDeterministicSeo(input);

  const aiConfig = input.aiConfig;
  if (!aiConfig || !aiConfig.apiKey.trim()) {
    return deterministic;
  }

  try {
    const prompt = buildAiPrompt(input, maxHashtags, lowercaseOnly);
    const draft = await requestAiDraft(aiConfig, prompt);
    if (!draft) {
      return deterministic;
    }
    return finalizeAiDraft(draft, input, deterministic, maxHashtags, lowercaseOnly) ?? deterministic;
  } catch {
    return deterministic;
  }
}
