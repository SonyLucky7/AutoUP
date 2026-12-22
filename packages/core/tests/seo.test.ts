import { describe, expect, it, vi } from "vitest";
import * as core from "../src/index.js";
import { classifyPublishError } from "../src/scheduler/index.js";
import {
  MetaTrendApiError,
  generatePlatformSeo,
  refreshLiveIgTrends,
  scoreHashtagPosts,
  validateHashtags,
  type TrendReport,
} from "../src/seo/index.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("scoreHashtagPosts", () => {
  it("applies exact VIDEO 1.5x, like/comment caps, and per-post tag deduplication", () => {
    const scores = scoreHashtagPosts([
      {
        media_type: "VIDEO",
        like_count: 200,
        comments_count: 20,
        caption: "Insane flip #BeamNGDrive! #beamngdrive #CarCrash.",
      },
      {
        media_type: "IMAGE",
        like_count: 100,
        comments_count: 10,
        caption: "Photo frame #carcrash #crashtest",
      },
      {
        media_type: "VIDEO",
        like_count: 250_000, // capped at 100_000
        comments_count: 9_000, // capped at 5_000 (* 5 = 25_000)
        caption: "Maxed #viral",
      },
    ]);

    // (100 + 200 + 20 * 5) * 1.5 = 600
    // (100 + 100 + 10 * 5) * 1 = 250
    // (100 + 100_000 + 5_000 * 5) * 1.5 = 187_650
    expect(scores).toEqual({
      beamngdrive: 600,
      carcrash: 850,
      crashtest: 250,
      viral: 187_650,
    });
  });

  it("filters scores to allowedTags case-insensitively and ignores invalid counts", () => {
    const scores = scoreHashtagPosts(
      [
        {
          media_type: "VIDEO",
          like_count: -50,
          comments_count: Number.NaN,
          caption: "Test #BeamNGDrive #IgnoredTag #carcrash",
        },
      ],
      ["#BEAMNGDRIVE", "carcrash"]
    );

    expect(scores).toEqual({
      beamngdrive: 150,
      carcrash: 150,
    });
  });
});

describe("refreshLiveIgTrends", () => {
  it("discovers missing seed IDs, scores VIDEO top_media higher, and ranks tags highest-first", async () => {
    const requestedUrls: string[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(url);

      if (url.includes("/ig_hashtag_search") && url.includes("q=carcrash")) {
        return jsonResponse({ data: [{ id: "id_carcrash" }] });
      }
      if (url.includes("/id_beamng/top_media")) {
        return jsonResponse({
          data: [
            {
              media_type: "VIDEO",
              like_count: 500,
              comments_count: 40,
              caption: "Wild jump #BeamNGDrive #physics",
            },
            {
              media_type: "IMAGE",
              like_count: 100,
              comments_count: 2,
              caption: "Still shot #BeamNGDrive #screenshot",
            },
          ],
        });
      }
      if (url.includes("/id_carcrash/top_media")) {
        return jsonResponse({
          data: [
            {
              media_type: "VIDEO",
              like_count: 1000,
              comments_count: 100,
              caption: "Massive pileup #CarCrash #BeamNGDrive",
            },
          ],
        });
      }
      return jsonResponse({ data: [] });
    });

    const report = await refreshLiveIgTrends({
      igUserId: "17841400000000000",
      accessToken: "secret-meta-token",
      seedTags: ["BeamNGDrive", "#CarCrash"],
      seedIds: { beamngdrive: "id_beamng" },
      apiVersion: "v22.0",
      fetchImpl: fetchMock,
    });

    // Should not call ig_hashtag_search for already-cached beamngdrive
    expect(requestedUrls.filter((u) => u.includes("/ig_hashtag_search"))).toHaveLength(1);
    expect(requestedUrls.some((u) => u.includes("fields=like_count%2Ccomments_count%2Cmedia_type%2Ccaption") || u.includes("fields=like_count,comments_count,media_type,caption"))).toBe(true);

    expect(report.samplePostsAnalyzed).toBe(3);
    expect(report.seedIds).toEqual({
      beamngdrive: "id_beamng",
      carcrash: "id_carcrash",
    });
    // beamngdrive: (100+500+200)*1.5=1200 + (100+100+10)*1=210 + (100+1000+500)*1.5=2400 => 3810
    // carcrash: 2400
    // physics: 1200
    // screenshot: 210
    expect(report.tagScores).toEqual({
      beamngdrive: 3810,
      carcrash: 2400,
      physics: 1200,
      screenshot: 210,
    });
    expect(report.rankedTags).toEqual([
      { tag: "beamngdrive", score: 3810 },
      { tag: "carcrash", score: 2400 },
      { tag: "physics", score: 1200 },
      { tag: "screenshot", score: 210 },
    ]);
    expect(Number.isNaN(Date.parse(report.updatedAt))).toBe(false);
  });

  it("reuses provided seedIds without unnecessary hashtag discovery when seedTags is omitted", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes("/ig_hashtag_search")) {
        throw new Error(`Unexpected search call: ${url}`);
      }
      return jsonResponse({
        data: [{ media_type: "VIDEO", like_count: 10, comments_count: 2, caption: "#beamngdrive" }],
      });
    });

    const report = await refreshLiveIgTrends({
      igUserId: "123",
      accessToken: "tok",
      seedIds: { beamngdrive: "id_1" },
      fetchImpl: fetchMock,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(report.rankedTags).toEqual([{ tag: "beamngdrive", score: 180 }]);
  });

  it("throws MetaTrendApiError cleanly on Meta auth code 190 and checkpoint subcode 5258005 without leaking token", async () => {
    const secretToken = "EAAB_SUPER_SECRET_TOKEN_XYZ";

    const fetch190 = vi.fn<typeof fetch>(async () =>
      jsonResponse(
        {
          error: {
            code: 190,
            type: "OAuthException",
            message: `Session has expired for token ${secretToken}`,
          },
        },
        400
      )
    );

    await expect(
      refreshLiveIgTrends({
        igUserId: "123",
        accessToken: secretToken,
        seedTags: ["beamngdrive"],
        fetchImpl: fetch190,
      })
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(MetaTrendApiError);
      const apiErr = err as MetaTrendApiError;
      expect(apiErr.code).toBe(190);
      expect(apiErr.isFatalAuth).toBe(true);
      expect(apiErr.message).not.toContain(secretToken);
      expect(classifyPublishError(apiErr).kind).toBe("PAUSE_NEEDS_ACTION");
      expect(classifyPublishError(apiErr).errorCode).toBe("META_AUTH_190");
      return true;
    });

    const fetch5258005 = vi.fn<typeof fetch>(async () =>
      jsonResponse(
        {
          error: {
            code: 190,
            error_subcode: 5258005,
            type: "OAuthException",
            message: "Security checkpoint required",
          },
        },
        400
      )
    );

    await expect(
      refreshLiveIgTrends({
        igUserId: "123",
        accessToken: secretToken,
        seedIds: { beamngdrive: "id_1" },
        fetchImpl: fetch5258005,
      })
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(MetaTrendApiError);
      const apiErr = err as MetaTrendApiError;
      expect(apiErr.error_subcode).toBe(5258005);
      expect(apiErr.isFatalAuth).toBe(true);
      expect(classifyPublishError(apiErr).errorCode).toBe("META_SECURITY_CHECKPOINT_5258005");
      return true;
    });
  });

  it("skips non-auth errors for an individual seed while keeping healthy seeds", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes("bad_id")) {
        return jsonResponse({ error: { code: 100, message: "Invalid hashtag id" } }, 400);
      }
      return jsonResponse({
        data: [{ media_type: "IMAGE", like_count: 50, comments_count: 0, caption: "#carcrash" }],
      });
    });

    const report = await refreshLiveIgTrends({
      igUserId: "123",
      accessToken: "tok",
      seedIds: { bad: "bad_id", good: "good_id" },
      fetchImpl: fetchMock,
    });

    expect(report.samplePostsAnalyzed).toBe(1);
    expect(report.rankedTags).toEqual([{ tag: "carcrash", score: 150 }]);
  });

  it("redacts raw and URL-encoded access tokens when fetchImpl rejects with a URL error", async () => {
    const rawToken = "EAAB/secret+token=value&foo";
    const encodedToken = encodeURIComponent(rawToken);
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      throw new Error(`request failed for ${String(input)} (raw: ${rawToken})`);
    });

    await expect(
      refreshLiveIgTrends({
        igUserId: "123",
        accessToken: rawToken,
        seedTags: ["cooking"],
        fetchImpl: fetchMock,
      })
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(Error);
      const message = (err as Error).message;
      expect(message).not.toContain(rawToken);
      expect(message).not.toContain(encodedToken);
      expect(message).toContain("[REDACTED]");
      return true;
    });
  });
});

describe("validateHashtags", () => {
  it("returns parsed #\\S+ tokens when rules pass", () => {
    expect(
      validateHashtags("Epic run!\n#beamngdrive #carcrash #crashtest #gaming #reels", {
        maxHashtags: 5,
        lowercaseOnly: true,
        exactCount: true,
      })
    ).toEqual(["#beamngdrive", "#carcrash", "#crashtest", "#gaming", "#reels"]);
  });

  it("rejects excess tags, exactCount mismatches, uppercase tags, and invalid maxHashtags", () => {
    expect(() =>
      validateHashtags("#a #b #c #d #e #f", { maxHashtags: 5, lowercaseOnly: true })
    ).toThrow(/at most 5/i);

    expect(() =>
      validateHashtags("#a #b #c", { maxHashtags: 5, lowercaseOnly: true, exactCount: true })
    ).toThrow(/exactly 5/i);

    expect(() =>
      validateHashtags("#beamngdrive #CarCrash", { maxHashtags: 5, lowercaseOnly: true })
    ).toThrow(/lowercase/i);

    expect(
      validateHashtags("#BeamNGDrive #CarCrash", { maxHashtags: 5, lowercaseOnly: false })
    ).toEqual(["#BeamNGDrive", "#CarCrash"]);

    expect(() =>
      validateHashtags("#a", { maxHashtags: -1, lowercaseOnly: true })
    ).toThrow(RangeError);
  });
});

describe("generatePlatformSeo", () => {
  const trendReport: TrendReport = {
    updatedAt: "2026-12-22T10:00:00.000Z",
    samplePostsAnalyzed: 40,
    seedIds: { beamngdrive: "1", carcrash: "2" },
    tagScores: { beamngdrive: 5000, carcrash: 4200, crashtest: 3000, physics: 2500 },
    rankedTags: [
      { tag: "beamngdrive", score: 5000 },
      { tag: "carcrash", score: 4200 },
      { tag: "crashtest", score: 3000 },
      { tag: "physics", score: 2500 },
    ],
  };

  it("enforces strictly 5 lowercase hashtags for Instagram regardless of uppercase or excess inputs", async () => {
    const result = await generatePlatformSeo({
      platform: "instagram",
      filename: "001_BeamNG_Supra_vs_MonsterTruck.mp4",
      existingTags: ["#BeamNGDrive", "#CarCrash", "#SUPRA", "#MonsterTruck", "#ExtraOne", "#ExtraTwo"],
      featuredSubjects: ["Supra MK4", "Monster Truck"],
      category: "Car Crash",
      orderIndex: 1,
      trendReport,
      rule: {
        maxHashtags: 5,
        lowercaseTagsOnly: true,
        igKeywordTemplate: "{title} featuring {subjects} #TemplateLeak",
      },
    });

    expect(result.usedAi).toBe(false);
    expect(result.hashtags).toHaveLength(5);
    expect(result.hashtags).toEqual([
      "#beamngdrive",
      "#carcrash",
      "#supra",
      "#monstertruck",
      "#extraone",
    ]);
    expect(result.tags).toEqual(["beamngdrive", "carcrash", "supra", "monstertruck", "extraone"]);
    expect(
      validateHashtags(result.caption, { maxHashtags: 5, lowercaseOnly: true, exactCount: true })
    ).toEqual(result.hashtags);
    expect(result.caption.toLowerCase()).toContain("supra mk4");
  });

  it("fills Instagram up to strictly 5 lowercase tags using trendReport when existingTags are sparse", async () => {
    const result = await generatePlatformSeo({
      platform: "instagram",
      filename: "002_MegaRamp.mp4",
      existingTags: ["#BEAMNGDRIVE"],
      trendReport,
    });

    expect(result.hashtags).toEqual([
      "#beamngdrive",
      "#carcrash",
      "#crashtest",
      "#physics",
      "#megaramp",
    ]);
    expect(
      validateHashtags(result.caption, { maxHashtags: 5, lowercaseOnly: true, exactCount: true })
    ).toEqual(result.hashtags);
  });

  it("strips hash prefixes from featuredSubjects and category so Instagram captions and YouTube descriptions stay valid", async () => {
    const igResult = await generatePlatformSeo({
      platform: "instagram",
      filename: "010_GarlicPasta.mp4",
      featuredSubjects: ["#Pasta", "#QuickMeals"],
      category: "#Cooking",
      rule: { maxHashtags: 5, lowercaseTagsOnly: true },
    });

    expect(
      validateHashtags(igResult.caption, { maxHashtags: 5, lowercaseOnly: true, exactCount: true })
    ).toEqual(igResult.hashtags);
    expect(igResult.caption).toContain("Pasta, QuickMeals");
    expect(igResult.caption).toContain("Cooking");

    const ytResult = await generatePlatformSeo({
      platform: "youtube",
      filename: "011_GarlicPasta.mp4",
      title: "10 Minute Garlic Butter Pasta",
      featuredSubjects: ["#Pasta", "#QuickMeals"],
      category: "#Cooking",
      rule: { maxHashtags: 5, lowercaseTagsOnly: true },
    });

    expect(
      validateHashtags(ytResult.description, { maxHashtags: 5, lowercaseOnly: true })
    ).toEqual(ytResult.hashtags);
    expect(ytResult.description).toContain("Pasta, QuickMeals");
  });

  it("enforces maxHashtags and lowercaseTagsOnly for Facebook Reels", async () => {
    const result = await generatePlatformSeo({
      platform: "facebook",
      filename: "003_BridgeDrop.mp4",
      existingTags: ["#BridgeDrop", "#CARCRASH", "#Physics"],
      trendReport,
      rule: { maxHashtags: 4, lowercaseTagsOnly: true },
    });

    expect(result.hashtags).toHaveLength(4);
    expect(
      validateHashtags(result.caption, { maxHashtags: 4, lowercaseOnly: true })
    ).toEqual(result.hashtags);
  });

  it("clamps YouTube Shorts title cleanly to <= 100 chars without mid-word or surrogate cuts and appends #shorts", async () => {
    const longTitle =
      "Unbelievable Ultra High Speed Suspension Destruction Test On The Steepest Mountain Highway Ramp Ever Built In BeamNG Drive";
    const result = await generatePlatformSeo({
      platform: "youtube",
      filename: "004_MountainRamp.mp4",
      title: longTitle,
      description: "Full physics crash test breakdown.",
      existingTags: ["BeamNGDrive", "CarCrash"],
      trendReport,
    });

    expect(result.title.length).toBeLessThanOrEqual(100);
    expect(result.title).toMatch(/#shorts$/i);
    // Word boundary check: text before " #shorts" should match a prefix of longTitle ending on a full word
    const body = result.title.slice(0, -" #shorts".length);
    expect(longTitle.startsWith(body)).toBe(true);
    expect(longTitle[body.length]).toBe(" ");
    expect(result.description).toContain("Full physics crash test breakdown.");
    expect(result.hashtags).toContain("#shorts");
    expect(result.tags).toContain("shorts");

    // Emoji surrogate-pair safety near 100-char boundary
    const emojiTitle = `${"A".repeat(90)}🚗 ${"B".repeat(20)}`;
    const emojiResult = await generatePlatformSeo({
      platform: "youtube",
      filename: "005_Emoji.mp4",
      title: emojiTitle,
    });
    expect(emojiResult.title.length).toBeLessThanOrEqual(100);
    expect(emojiResult.title).toMatch(/#shorts$/i);
    // Verify no lone surrogate code units
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(emojiResult.title)).toBe(
      false
    );
  });

  it("uses BYOK OpenAI-compatible response, normalizes hashtags, and clamps YouTube title", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      expect(String(input)).toBe("https://proxy.example.com/v1/chat/completions");
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe("Bearer sk-byok-test");
      return jsonResponse({
        choices: [
          {
            message: {
              content: JSON.stringify({
                title: "Wild AI Crash Test " + "Challenge ".repeat(15),
                caption: "AI hook line for maximum retention!",
                description: "AI keyword-rich description.",
                hashtags: ["#BeamNGDrive", "#CarCrash", "#Shorts", "#Physics", "#Viral"],
              }),
            },
          },
        ],
      });
    });

    const result = await generatePlatformSeo({
      platform: "youtube",
      filename: "006_AiTest.mp4",
      aiConfig: {
        provider: "openai",
        apiKey: "sk-byok-test",
        baseUrl: "https://proxy.example.com/v1",
        fetchImpl: fetchMock,
      },
    });

    expect(result.usedAi).toBe(true);
    expect(result.title.length).toBeLessThanOrEqual(100);
    expect(result.title).toMatch(/#shorts$/i);
    expect(result.hashtags).toEqual(["#beamngdrive", "#carcrash", "#shorts", "#physics", "#viral"]);
    expect(result.description).toContain("AI keyword-rich description.");
  });

  it("uses BYOK Gemini response with x-goog-api-key header and no key in URL", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      expect(url).toContain("generativelanguage.googleapis.com");
      expect(url).not.toContain("gemini-secret-key");
      const headers = new Headers(init?.headers);
      expect(headers.get("x-goog-api-key")).toBe("gemini-secret-key");
      return jsonResponse({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: "```json\n" + JSON.stringify({
                    caption: "Wait for the final impact!",
                    hashtags: ["#BeamNGDrive", "#CarCrash", "#CrashTest", "#Physics", "#Reels"],
                  }) + "\n```",
                },
              ],
            },
          },
        ],
      });
    });

    const result = await generatePlatformSeo({
      platform: "instagram",
      filename: "007_Gemini.mp4",
      aiConfig: {
        provider: "gemini",
        apiKey: "gemini-secret-key",
        fetchImpl: fetchMock,
      },
    });

    expect(result.usedAi).toBe(true);
    expect(result.caption).toContain("Wait for the final impact!");
    expect(
      validateHashtags(result.caption, { maxHashtags: 5, lowercaseOnly: true, exactCount: true })
    ).toEqual(["#beamngdrive", "#carcrash", "#crashtest", "#physics", "#reels"]);
  });

  it("falls back gracefully to deterministic SEO when BYOK AI fails or violates hashtag bounds", async () => {
    const failingFetch = vi.fn<typeof fetch>(async () => jsonResponse({ error: "boom" }, 500));
    const failedFallback = await generatePlatformSeo({
      platform: "instagram",
      filename: "008_Fallback.mp4",
      trendReport,
      aiConfig: { provider: "openai", apiKey: "sk-fail", fetchImpl: failingFetch },
    });
    expect(failedFallback.usedAi).toBe(false);
    expect(
      validateHashtags(failedFallback.caption, {
        maxHashtags: 5,
        lowercaseOnly: true,
        exactCount: true,
      })
    ).toHaveLength(5);

    const overflowFetch = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        choices: [
          {
            message: {
              content: JSON.stringify({
                caption: "Too many tags!",
                hashtags: ["#one", "#two", "#three", "#four", "#five", "#six"],
              }),
            },
          },
        ],
      })
    );
    const boundsFallback = await generatePlatformSeo({
      platform: "instagram",
      filename: "009_Overflow.mp4",
      trendReport,
      aiConfig: { provider: "openai", apiKey: "sk-overflow", fetchImpl: overflowFetch },
    });
    expect(boundsFallback.usedAi).toBe(false);
    expect(
      validateHashtags(boundsFallback.caption, {
        maxHashtags: 5,
        lowercaseOnly: true,
        exactCount: true,
      })
    ).toHaveLength(5);
  });

  it("re-exports SEO utilities from the root @autoup/core entry point", () => {
    expect(core.scoreHashtagPosts).toBe(scoreHashtagPosts);
    expect(core.refreshLiveIgTrends).toBe(refreshLiveIgTrends);
    expect(core.validateHashtags).toBe(validateHashtags);
    expect(core.generatePlatformSeo).toBe(generatePlatformSeo);
  });
});
