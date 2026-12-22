import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_INSTAGRAM_HASHTAG_RULE,
  DryRunAdapter,
  FacebookPageAdapter,
  InstagramAdapter,
  PlatformApiError,
  YouTubeAdapter,
  createAdapter,
  redactSecrets,
  safeFetch,
  safeReadText,
} from "../src/adapters/index.js";
import type { PublishContext } from "../src/adapters/index.js";
import { classifyPublishError } from "../src/scheduler/index.js";

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      ...headers,
    },
  });
}

function makeMedia(overrides: Partial<PublishContext["media"]> = {}): PublishContext["media"] {
  const bytes = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]);
  return {
    filename: "clip-01.mp4",
    mimeType: "video/mp4",
    bytesSize: bytes.byteLength,
    getBody: vi.fn(async () => bytes),
    ...overrides,
  };
}

function getRequestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") {
    return input;
  }
  if (input instanceof URL) {
    return input.toString();
  }
  return input.url;
}

function getHeader(init: RequestInit | undefined, name: string): string | null {
  return new Headers(init?.headers).get(name);
}

describe("InstagramAdapter", () => {
  it("uses video_url + Range 206 probe, polls container, publishes, and returns permalink", async () => {
    const calls: Array<{ url: string; method: string; headers: Headers; body: BodyInit | null }> = [];
    const logs: Array<{ step: string; level: string; message: string }> = [];
    const sleepCalls: number[] = [];
    let pollCount = 0;

    const fetchImpl: typeof fetch = vi.fn(async (input, init) => {
      const url = getRequestUrl(input);
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({
        url,
        method,
        headers: new Headers(init?.headers),
        body: init?.body ?? null,
      });

      if (url === "https://cdn.example.com/clips/clip-01.mp4") {
        return new Response(new Uint8Array([0, 1]), { status: 206 });
      }
      if (url === "https://graph.facebook.com/v22.0/ig-123/media" && method === "POST") {
        return jsonResponse({ id: "container-1" });
      }
      if (url.startsWith("https://graph.facebook.com/v22.0/container-1?fields=status_code")) {
        pollCount += 1;
        return jsonResponse({
          status_code: pollCount === 1 ? "IN_PROGRESS" : "FINISHED",
          status: pollCount === 1 ? "Processing" : "Finished",
        });
      }
      if (url === "https://graph.facebook.com/v22.0/ig-123/media_publish" && method === "POST") {
        return jsonResponse({ id: "media-999" });
      }
      if (url.startsWith("https://graph.facebook.com/v22.0/media-999?fields=permalink")) {
        return jsonResponse({ permalink: "https://www.instagram.com/reel/Cxyz123/" });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    const adapter = new InstagramAdapter({
      fetchImpl,
      sleepImpl: async (ms) => {
        sleepCalls.push(ms);
      },
    });
    const media = makeMedia({ publicHttpsUrl: "https://cdn.example.com/clips/clip-01.mp4" });

    const outcome = await adapter.publish({
      platform: "instagram",
      caption: "Morning drive clip\n\n#cars #reels #viral #explore #shorts",
      hashtagRule: { maxHashtags: 5, lowercaseOnly: true, exactCount: true },
      media,
      credentials: {
        igUserId: "ig-123",
        accessToken: "ig-secret-token",
      },
      onLog: (step, level, message) => {
        logs.push({ step, level, message });
      },
    });

    expect(outcome).toEqual({
      externalId: "media-999",
      permalink: "https://www.instagram.com/reel/Cxyz123/",
      simulated: false,
    });
    expect(media.getBody).not.toHaveBeenCalled();
    expect(calls[0]?.headers.get("range")).toBe("bytes=0-1");

    const createBody = new URLSearchParams(String(calls[1]?.body ?? ""));
    expect(createBody.get("media_type")).toBe("REELS");
    expect(createBody.get("video_url")).toBe("https://cdn.example.com/clips/clip-01.mp4");
    expect(createBody.get("share_to_feed")).toBe("true");
    expect(calls[1]?.headers.get("authorization")).toBe("Bearer ig-secret-token");

    const publishBody = new URLSearchParams(String(calls[4]?.body ?? ""));
    expect(publishBody.get("creation_id")).toBe("container-1");
    expect(sleepCalls.length).toBeGreaterThanOrEqual(1);
    expect(logs.some((entry) => entry.step === "init_container")).toBe(true);
    expect(logs.some((entry) => entry.step === "poll")).toBe(true);
    expect(logs.some((entry) => entry.step === "publish")).toBe(true);
  });

  it("falls back automatically to rupload binary upload when video_url returns Meta error 2207077", async () => {
    const calls: Array<{ url: string; method: string; headers: Headers; body: BodyInit | null }> = [];
    const fetchImpl: typeof fetch = vi.fn(async (input, init) => {
      const url = getRequestUrl(input);
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({
        url,
        method,
        headers: new Headers(init?.headers),
        body: init?.body ?? null,
      });

      if (url === "https://cdn.example.com/clips/clip-01.mp4") {
        return new Response(new Uint8Array([0, 1]), { status: 206 });
      }
      if (url === "https://graph.facebook.com/v22.0/ig-123/media" && method === "POST") {
        const params = new URLSearchParams(String(init?.body ?? ""));
        if (params.get("video_url")) {
          return jsonResponse(
            {
              error: {
                message: "Media could not be fetched from video_url",
                type: "OAuthException",
                code: 2207077,
              },
            },
            400
          );
        }
        expect(params.get("upload_type")).toBe("resumable");
        return jsonResponse({
          id: "container-rupload-1",
          uri: "https://rupload.facebook.com/ig-api-upload/v22.0/container-rupload-1",
        });
      }
      if (url === "https://rupload.facebook.com/ig-api-upload/v22.0/container-rupload-1") {
        return jsonResponse({ success: true });
      }
      if (url.startsWith("https://graph.facebook.com/v22.0/container-rupload-1?fields=status_code")) {
        return jsonResponse({ status_code: "FINISHED", status: "Finished" });
      }
      if (url === "https://graph.facebook.com/v22.0/ig-123/media_publish" && method === "POST") {
        return jsonResponse({ id: "media-fallback-42" });
      }
      if (url.startsWith("https://graph.facebook.com/v22.0/media-fallback-42?fields=permalink")) {
        return jsonResponse({ permalink: "https://www.instagram.com/reel/Fallback42/" });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    const adapter = new InstagramAdapter({ fetchImpl, sleepImpl: async () => {} });
    const media = makeMedia({ publicHttpsUrl: "https://cdn.example.com/clips/clip-01.mp4" });

    const outcome = await adapter.publish({
      platform: "instagram",
      caption: "Fallback clip\n\n#reels #cars #viral #explore #shorts",
      media,
      credentials: {
        igUserId: "ig-123",
        accessToken: "ig-fallback-token",
      },
    });

    expect(outcome).toEqual({
      externalId: "media-fallback-42",
      permalink: "https://www.instagram.com/reel/Fallback42/",
      simulated: false,
    });
    expect(media.getBody).toHaveBeenCalledTimes(1);

    const ruploadCall = calls.find((c) => c.url.startsWith("https://rupload.facebook.com/"));
    expect(ruploadCall).toBeDefined();
    expect(ruploadCall?.method).toBe("POST");
    expect(ruploadCall?.headers.get("authorization")).toBe("OAuth ig-fallback-token");
    expect(ruploadCall?.headers.get("offset")).toBe("0");
    expect(ruploadCall?.headers.get("file_size")).toBe(String(media.bytesSize));
  });

  it("handles Meta rupload HTTP 400 quirk by checking container status before failing", async () => {
    let statusChecks = 0;
    const fetchImpl: typeof fetch = vi.fn(async (input, init) => {
      const url = getRequestUrl(input);
      const method = (init?.method ?? "GET").toUpperCase();

      if (url === "https://graph.facebook.com/v22.0/ig-123/media" && method === "POST") {
        return jsonResponse({
          id: "container-quirk",
          uri: "https://rupload.facebook.com/ig-api-upload/v22.0/container-quirk",
        });
      }
      if (url === "https://rupload.facebook.com/ig-api-upload/v22.0/container-quirk") {
        return jsonResponse({ error: { message: "Temporary upload warning", code: 100 } }, 400);
      }
      if (url.startsWith("https://graph.facebook.com/v22.0/container-quirk?fields=status_code")) {
        statusChecks += 1;
        return jsonResponse({
          status_code: statusChecks === 1 ? "IN_PROGRESS" : "FINISHED",
        });
      }
      if (url === "https://graph.facebook.com/v22.0/ig-123/media_publish") {
        return jsonResponse({ id: "media-quirk-7" });
      }
      if (url.startsWith("https://graph.facebook.com/v22.0/media-quirk-7?fields=permalink")) {
        return jsonResponse({ permalink: "https://www.instagram.com/reel/Quirk7/" });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    const adapter = new InstagramAdapter({ fetchImpl, sleepImpl: async () => {} });
    const outcome = await adapter.publish({
      platform: "instagram",
      caption: "Quirk clip\n\n#reels #cars #viral #explore #shorts",
      media: makeMedia(),
      credentials: { igUserId: "ig-123", accessToken: "tok" },
    });

    expect(outcome.externalId).toBe("media-quirk-7");
    expect(statusChecks).toBeGreaterThanOrEqual(2);
  });

  it("falls back to rupload when Range probe fails", async () => {
    const fetchImpl: typeof fetch = vi.fn(async (input, init) => {
      const url = getRequestUrl(input);
      if (url === "https://cdn.example.com/clips/missing.mp4") {
        return new Response("Forbidden", { status: 403 });
      }
      if (url === "https://graph.facebook.com/v22.0/ig-123/media") {
        const params = new URLSearchParams(String(init?.body ?? ""));
        expect(params.get("upload_type")).toBe("resumable");
        return jsonResponse({
          id: "c-probe-fallback",
          uri: "https://rupload.facebook.com/ig-api-upload/v22.0/c-probe-fallback",
        });
      }
      if (url.startsWith("https://rupload.facebook.com/")) {
        return jsonResponse({ success: true });
      }
      if (url.startsWith("https://graph.facebook.com/v22.0/c-probe-fallback?fields=status_code")) {
        return jsonResponse({ status_code: "FINISHED" });
      }
      if (url === "https://graph.facebook.com/v22.0/ig-123/media_publish") {
        return jsonResponse({ id: "m-probe-1" });
      }
      if (url.startsWith("https://graph.facebook.com/v22.0/m-probe-1?fields=permalink")) {
        return jsonResponse({ permalink: "https://www.instagram.com/reel/Probe1/" });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const adapter = new InstagramAdapter({ fetchImpl, sleepImpl: async () => {} });
    const outcome = await adapter.publish({
      platform: "instagram",
      caption: "Probe fallback\n\n#reels #cars #viral #explore #shorts",
      media: makeMedia({ publicHttpsUrl: "https://cdn.example.com/clips/missing.mp4" }),
      credentials: { igUserId: "ig-123", accessToken: "tok" },
    });

    expect(outcome.externalId).toBe("m-probe-1");
  });

  it("skips Range probe and falls back to rupload when publicHttpsUrl is not https", async () => {
    const urlsCalled: string[] = [];
    const fetchImpl: typeof fetch = vi.fn(async (input) => {
      const url = getRequestUrl(input);
      urlsCalled.push(url);
      if (url === "https://graph.facebook.com/v22.0/ig-123/media") {
        return jsonResponse({
          id: "c-http-fallback",
          uri: "https://rupload.facebook.com/ig-api-upload/v22.0/c-http-fallback",
        });
      }
      if (url.startsWith("https://rupload.facebook.com/")) {
        return jsonResponse({ success: true });
      }
      if (url.startsWith("https://graph.facebook.com/v22.0/c-http-fallback?fields=status_code")) {
        return jsonResponse({ status_code: "FINISHED" });
      }
      if (url === "https://graph.facebook.com/v22.0/ig-123/media_publish") {
        return jsonResponse({ id: "m-http-1" });
      }
      if (url.startsWith("https://graph.facebook.com/v22.0/m-http-1?fields=permalink")) {
        return jsonResponse({ permalink: "https://www.instagram.com/reel/Http1/" });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const adapter = new InstagramAdapter({ fetchImpl, sleepImpl: async () => {} });
    const outcome = await adapter.publish({
      platform: "instagram",
      caption: "Insecure url fallback\n\n#reels #cars #viral #explore #shorts",
      media: makeMedia({ publicHttpsUrl: "http://insecure.example.com/video.mp4" }),
      credentials: { igUserId: "ig-123", accessToken: "tok" },
    });

    expect(outcome.externalId).toBe("m-http-1");
    expect(urlsCalled.some((u) => u.startsWith("http://"))).toBe(false);
  });

  it("never falls back to rupload on fatal Meta checkpoint 5258005 and redacts tokens", async () => {
    const rawToken = "EAAB/secret+token=value";
    const encodedToken = encodeURIComponent(rawToken);
    const urlsCalled: string[] = [];

    const fetchImpl: typeof fetch = vi.fn(async (input) => {
      const url = getRequestUrl(input);
      urlsCalled.push(url);

      if (url === "https://cdn.example.com/clips/clip-01.mp4") {
        return new Response(new Uint8Array([0, 1]), { status: 206 });
      }
      if (url === "https://graph.facebook.com/v22.0/ig-123/media") {
        return jsonResponse(
          {
            error: {
              message: `Checkpoint required for token ${rawToken} (${encodedToken})`,
              type: "OAuthException",
              code: 190,
              error_subcode: 5258005,
            },
          },
          400
        );
      }
      throw new Error(`Should not fall back: ${url}`);
    });

    const adapter = new InstagramAdapter({ fetchImpl, sleepImpl: async () => {} });
    const media = makeMedia({ publicHttpsUrl: "https://cdn.example.com/clips/clip-01.mp4" });

    let caught: unknown;
    try {
      await adapter.publish({
        platform: "instagram",
        caption: "Blocked clip\n\n#reels #cars #viral #explore #shorts",
        media,
        credentials: { igUserId: "ig-123", accessToken: rawToken },
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(PlatformApiError);
    const apiErr = caught as PlatformApiError;
    expect(apiErr.code).toBe(190);
    expect(apiErr.error_subcode).toBe(5258005);
    expect(apiErr.message).not.toContain(rawToken);
    expect(apiErr.message).not.toContain(encodedToken);
    expect(apiErr.message).toContain("[REDACTED]");
    expect(media.getBody).not.toHaveBeenCalled();
    expect(urlsCalled.some((u) => u.includes("rupload"))).toBe(false);

    const classified = classifyPublishError(apiErr);
    expect(classified.kind).toBe("PAUSE_NEEDS_ACTION");
    expect(classified.errorCode).toBe("META_SECURITY_CHECKPOINT_5258005");
  });

  it("enforces hashtagRule before issuing any network requests", async () => {
    const fetchImpl = vi.fn();
    const adapter = new InstagramAdapter({ fetchImpl });

    await expect(
      adapter.publish({
        platform: "instagram",
        caption: "Bad tags #Cars #reels",
        hashtagRule: { maxHashtags: 5, lowercaseOnly: true },
        media: makeMedia(),
        credentials: { igUserId: "ig-123", accessToken: "tok" },
      })
    ).rejects.toThrow(/lowercase/i);

    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("enforces default 5-lowercase-tag rule when hashtagRule is omitted", async () => {
    expect(DEFAULT_INSTAGRAM_HASHTAG_RULE).toEqual({
      maxHashtags: 5,
      lowercaseOnly: true,
      exactCount: true,
    });
    const fetchImpl = vi.fn();
    const adapter = new InstagramAdapter({ fetchImpl });

    await expect(
      adapter.publish({
        platform: "instagram",
        caption: "Only one tag #reels",
        media: makeMedia(),
        credentials: { igUserId: "ig-123", accessToken: "tok" },
      })
    ).rejects.toThrow(/exactly 5 hashtags/i);

    await expect(
      adapter.publish({
        platform: "instagram",
        caption: "Uppercase tag #Reels #cars #viral #explore #shorts",
        media: makeMedia(),
        credentials: { igUserId: "ig-123", accessToken: "tok" },
      })
    ).rejects.toThrow(/lowercase/i);

    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("does not call getContainerStatus when rupload returns HTTP 400 with fatal 190/5258005", async () => {
    let statusChecks = 0;
    const fetchImpl: typeof fetch = vi.fn(async (input) => {
      const url = getRequestUrl(input);
      if (url === "https://graph.facebook.com/v22.0/ig-123/media") {
        return jsonResponse({
          id: "container-fatal",
          uri: "https://rupload.facebook.com/ig-api-upload/v22.0/container-fatal",
        });
      }
      if (url === "https://rupload.facebook.com/ig-api-upload/v22.0/container-fatal") {
        return jsonResponse(
          {
            error: {
              message: "Security checkpoint required",
              type: "OAuthException",
              code: 190,
              error_subcode: 5258005,
            },
          },
          400
        );
      }
      if (url.includes("fields=status_code")) {
        statusChecks += 1;
        return jsonResponse({ status_code: "IN_PROGRESS" });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const adapter = new InstagramAdapter({ fetchImpl, sleepImpl: async () => {} });
    await expect(
      adapter.publish({
        platform: "instagram",
        caption: "Fatal 400\n\n#reels #cars #viral #explore #shorts",
        media: makeMedia(),
        credentials: { igUserId: "ig-123", accessToken: "tok" },
      })
    ).rejects.toMatchObject({ code: 190, error_subcode: 5258005 });

    expect(statusChecks).toBe(0);
  });

  it("throws on container ERROR, EXPIRED, and poll timeout", async () => {
    const makeStatusAdapter = (statusCode: string, maxPollAttempts = 2) =>
      new InstagramAdapter({
        maxPollAttempts,
        sleepImpl: async () => {},
        fetchImpl: vi.fn(async (input) => {
          const url = getRequestUrl(input);
          if (url === "https://graph.facebook.com/v22.0/ig-123/media") {
            return jsonResponse({
              id: "c-status",
              uri: "https://rupload.facebook.com/ig-api-upload/v22.0/c-status",
            });
          }
          if (url.startsWith("https://rupload.facebook.com/")) {
            return jsonResponse({ success: true });
          }
          if (url.includes("fields=status_code")) {
            return jsonResponse({ status_code: statusCode, status: `Container ${statusCode}` });
          }
          throw new Error(`Unexpected fetch: ${url}`);
        }),
      });

    const baseCtx = (): PublishContext => ({
      platform: "instagram",
      caption: "Poll test\n\n#reels #cars #viral #explore #shorts",
      media: makeMedia(),
      credentials: { igUserId: "ig-123", accessToken: "tok" },
    });

    await expect(makeStatusAdapter("ERROR").publish(baseCtx())).rejects.toThrow(/ERROR/);
    await expect(makeStatusAdapter("EXPIRED").publish(baseCtx())).rejects.toThrow(/EXPIRED/);
    await expect(makeStatusAdapter("IN_PROGRESS", 2).publish(baseCtx())).rejects.toMatchObject({
      status: 504,
    });
  });

  it("returns empty permalink with WARN log when fetchPermalink fails after publish", async () => {
    const logs: Array<{ step: string; level: string; message: string }> = [];
    const fetchImpl: typeof fetch = vi.fn(async (input) => {
      const url = getRequestUrl(input);
      if (url === "https://graph.facebook.com/v22.0/ig-123/media") {
        return jsonResponse({
          id: "c-perm",
          uri: "https://rupload.facebook.com/ig-api-upload/v22.0/c-perm",
        });
      }
      if (url.startsWith("https://rupload.facebook.com/")) {
        return jsonResponse({ success: true });
      }
      if (url.includes("fields=status_code")) {
        return jsonResponse({ status_code: "FINISHED" });
      }
      if (url === "https://graph.facebook.com/v22.0/ig-123/media_publish") {
        return jsonResponse({ id: "media-perm-fail" });
      }
      if (url.includes("fields=permalink")) {
        return jsonResponse({ error: { message: "Temporary permalink error", code: 2 } }, 500);
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const adapter = new InstagramAdapter({ fetchImpl, sleepImpl: async () => {} });
    const outcome = await adapter.publish({
      platform: "instagram",
      caption: "Permalink fail\n\n#reels #cars #viral #explore #shorts",
      media: makeMedia(),
      credentials: { igUserId: "ig-123", accessToken: "tok" },
      onLog: (step, level, message) => {
        logs.push({ step, level, message });
      },
    });

    expect(outcome).toEqual({
      externalId: "media-perm-fail",
      permalink: "",
      simulated: false,
    });
    expect(logs.some((entry) => entry.level === "WARN" && /permalink/i.test(entry.message))).toBe(
      true
    );
  });

  it("strips query string from publicHttpsUrl probe failure logs", async () => {
    const logs: Array<{ level: string; message: string }> = [];
    const fetchImpl: typeof fetch = vi.fn(async (input) => {
      const url = getRequestUrl(input);
      if (url.startsWith("https://r2.example.com/")) {
        throw new Error(`connect failed for ${url}`);
      }
      if (url === "https://graph.facebook.com/v22.0/ig-123/media") {
        return jsonResponse({
          id: "c-probe-err",
          uri: "https://rupload.facebook.com/ig-api-upload/v22.0/c-probe-err",
        });
      }
      if (url.startsWith("https://rupload.facebook.com/")) {
        return jsonResponse({ success: true });
      }
      if (url.includes("fields=status_code")) {
        return jsonResponse({ status_code: "FINISHED" });
      }
      if (url === "https://graph.facebook.com/v22.0/ig-123/media_publish") {
        return jsonResponse({ id: "m-probe-err" });
      }
      return jsonResponse({ permalink: "https://www.instagram.com/reel/ProbeErr/" });
    });

    const adapter = new InstagramAdapter({ fetchImpl, sleepImpl: async () => {} });
    await adapter.publish({
      platform: "instagram",
      caption: "Probe err\n\n#reels #cars #viral #explore #shorts",
      media: makeMedia({
        publicHttpsUrl:
          "https://r2.example.com/clip.mp4?X-Amz-Signature=supersecret&customToken=hiddenvalue",
      }),
      credentials: { igUserId: "ig-123", accessToken: "tok" },
      onLog: (_step, level, message) => {
        logs.push({ level, message });
      },
    });

    const probeWarn = logs.find((entry) => entry.level === "WARN" && /range probe/i.test(entry.message));
    expect(probeWarn).toBeDefined();
    expect(probeWarn?.message).not.toContain("supersecret");
    expect(probeWarn?.message).not.toContain("hiddenvalue");
  });
});

describe("FacebookPageAdapter", () => {
  it("verifies pages_manage_posts, resolves Page token via /me/accounts, and completes 3-phase video_reels upload", async () => {
    const calls: Array<{ url: string; method: string; headers: Headers; body: BodyInit | null }> = [];
    const fetchImpl: typeof fetch = vi.fn(async (input, init) => {
      const url = getRequestUrl(input);
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({
        url,
        method,
        headers: new Headers(init?.headers),
        body: init?.body ?? null,
      });

      if (url === "https://graph.facebook.com/v22.0/me/permissions") {
        expect(getHeader(init, "authorization")).toBe("Bearer user-token-123");
        return jsonResponse({
          data: [{ permission: "pages_manage_posts", status: "granted" }],
        });
      }
      if (url.startsWith("https://graph.facebook.com/v22.0/me/accounts")) {
        return jsonResponse({
          data: [
            { id: "page-other", access_token: "other-tok" },
            { id: "page-555", access_token: "page-token-555" },
          ],
        });
      }
      if (url === "https://graph.facebook.com/v22.0/page-555/video_reels" && method === "POST") {
        const params = new URLSearchParams(String(init?.body ?? ""));
        expect(getHeader(init, "authorization")).toBe("Bearer page-token-555");
        if (params.get("upload_phase") === "start") {
          return jsonResponse({
            video_id: "vid-777",
            upload_url: "https://rupload.facebook.com/video-upload/v22.0/vid-777",
          });
        }
        if (params.get("upload_phase") === "finish") {
          expect(params.get("video_id")).toBe("vid-777");
          expect(params.get("video_state")).toBe("PUBLISHED");
          expect(params.get("description")).toBe("FB Reel caption #reels");
          return jsonResponse({ success: true });
        }
      }
      if (url === "https://rupload.facebook.com/video-upload/v22.0/vid-777") {
        expect(getHeader(init, "authorization")).toBe("OAuth page-token-555");
        expect(getHeader(init, "offset")).toBe("0");
        return jsonResponse({ success: true });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    const adapter = new FacebookPageAdapter({ fetchImpl });
    const media = makeMedia();
    const outcome = await adapter.publish({
      platform: "facebook",
      caption: "FB Reel caption #reels",
      media,
      credentials: {
        pageId: "page-555",
        accessToken: "user-token-123",
      },
    });

    expect(outcome).toEqual({
      externalId: "vid-777",
      permalink: "https://www.facebook.com/reel/vid-777/",
      simulated: false,
    });
    const ruploadCall = calls.find((c) => c.url.includes("rupload.facebook.com"));
    expect(ruploadCall?.headers.get("file_size")).toBe(String(media.bytesSize));
  });

  it("throws PlatformApiError when pages_manage_posts permission is missing", async () => {
    const fetchImpl: typeof fetch = vi.fn(async (input) => {
      const url = getRequestUrl(input);
      if (url === "https://graph.facebook.com/v22.0/me/permissions") {
        return jsonResponse({
          data: [{ permission: "public_profile", status: "granted" }],
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const adapter = new FacebookPageAdapter({ fetchImpl });
    let caught: unknown;
    try {
      await adapter.publish({
        platform: "facebook",
        caption: "No perms",
        media: makeMedia(),
        credentials: {
          pageId: "page-555",
          accessToken: "user-secret-xyz",
        },
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(PlatformApiError);
    expect((caught as PlatformApiError).message).toMatch(/pages_manage_posts/);
    expect((caught as PlatformApiError).message).not.toContain("user-secret-xyz");
    const classified = classifyPublishError(caught);
    expect(classified.kind).toBe("PAUSE_NEEDS_ACTION");
    expect(classified.errorCode).toBe("META_MISSING_PERMISSION");
  });

  it("uses supplied pageAccessToken directly and sets duplex half for ReadableStream bodies", async () => {
    const urlsCalled: string[] = [];
    let capturedUploadInit: (RequestInit & { duplex?: string }) | undefined;

    const fetchImpl: typeof fetch = vi.fn(async (input, init) => {
      const url = getRequestUrl(input);
      urlsCalled.push(url);
      if (url === "https://graph.facebook.com/v22.0/page-9/video_reels") {
        const params = new URLSearchParams(String(init?.body ?? ""));
        if (params.get("upload_phase") === "start") {
          return jsonResponse({
            video_id: "vid-stream-1",
            upload_url: "https://rupload.facebook.com/video-upload/v22.0/vid-stream-1",
          });
        }
        return jsonResponse({ success: true });
      }
      if (url === "https://rupload.facebook.com/video-upload/v22.0/vid-stream-1") {
        capturedUploadInit = init as RequestInit & { duplex?: string };
        return jsonResponse({ success: true });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3, 4]));
        controller.close();
      },
    });
    const adapter = new FacebookPageAdapter({ fetchImpl });
    const outcome = await adapter.publish({
      platform: "facebook",
      caption: "Streamed reel #reels",
      media: makeMedia({ bytesSize: 4, getBody: vi.fn(async () => stream) }),
      credentials: { pageId: "page-9", pageAccessToken: "direct-page-token" },
    });

    expect(outcome.externalId).toBe("vid-stream-1");
    expect(urlsCalled.some((u) => u.includes("/me/permissions") || u.includes("/me/accounts"))).toBe(false);
    expect(capturedUploadInit?.duplex).toBe("half");
  });

  it("strips access_token from /me/accounts paging.next and logs WARN on cross-origin next URL", async () => {
    const accountUrls: string[] = [];
    const logs: Array<{ level: string; message: string }> = [];

    const fetchImpl: typeof fetch = vi.fn(async (input) => {
      const url = getRequestUrl(input);
      if (url === "https://graph.facebook.com/v22.0/me/permissions") {
        return jsonResponse({ data: [{ permission: "pages_manage_posts", status: "granted" }] });
      }
      if (url.startsWith("https://graph.facebook.com/v22.0/me/accounts")) {
        accountUrls.push(url);
        if (accountUrls.length === 1) {
          return jsonResponse({
            data: [{ id: "page-1", access_token: "tok-1" }],
            paging: {
              next: "https://graph.facebook.com/v22.0/me/accounts?fields=id,access_token,name&after=cursor2&access_token=leaked-token",
            },
          });
        }
        return jsonResponse({
          data: [{ id: "page-2", access_token: "tok-2" }],
          paging: {
            next: "https://evil.example.com/steal?access_token=bad",
          },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const adapter = new FacebookPageAdapter({ fetchImpl });
    await expect(
      adapter.publish({
        platform: "facebook",
        caption: "Missing page",
        media: makeMedia(),
        credentials: { pageId: "page-missing", accessToken: "user-tok" },
        onLog: (_step, level, message) => {
          logs.push({ level, message });
        },
      })
    ).rejects.toMatchObject({ status: 404 });

    expect(accountUrls).toHaveLength(2);
    expect(accountUrls[1]).toContain("after=cursor2");
    expect(accountUrls[1]).not.toContain("access_token=");
    expect(accountUrls[1]).not.toContain("leaked-token");
    expect(logs.some((entry) => entry.level === "WARN" && /paging\.next/i.test(entry.message))).toBe(
      true
    );
  });
});

describe("YouTubeAdapter", () => {
  it("runs resumable upload with private publishAt scheduling and inserts into playlistItems", async () => {
    const calls: Array<{ url: string; method: string; headers: Headers; body: BodyInit | null }> = [];
    const fetchImpl: typeof fetch = vi.fn(async (input, init) => {
      const url = getRequestUrl(input);
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({
        url,
        method,
        headers: new Headers(init?.headers),
        body: init?.body ?? null,
      });

      if (
        url ===
        "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status"
      ) {
        return new Response(null, {
          status: 200,
          headers: {
            Location: "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=session-42",
          },
        });
      }
      if (url === "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=session-42") {
        return jsonResponse({ id: "ytVid99" });
      }
      if (url === "https://www.googleapis.com/youtube/v3/playlistItems?part=snippet") {
        return jsonResponse({ id: "pli-1" });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    const adapter = new YouTubeAdapter({ fetchImpl });
    const media = makeMedia();
    const scheduledAt = new Date("2026-12-25T15:00:00.000Z");

    const outcome = await adapter.publish({
      platform: "youtube",
      title: "Awesome Short #shorts",
      caption: "Awesome short caption #shorts",
      description: "Awesome short description #shorts",
      tags: ["shorts", "cars"],
      categoryId: "2",
      scheduledAt,
      useNativeSchedule: true,
      playlistId: "PL-12345",
      media,
      credentials: { accessToken: "yt-token-1" },
    });

    expect(outcome).toEqual({
      externalId: "ytVid99",
      permalink: "https://youtube.com/shorts/ytVid99",
      simulated: false,
    });

    const initBody = JSON.parse(String(calls[0]?.body)) as {
      snippet: Record<string, unknown>;
      status: Record<string, unknown>;
    };
    expect(calls[0]?.headers.get("authorization")).toBe("Bearer yt-token-1");
    expect(calls[0]?.headers.get("x-upload-content-length")).toBe(String(media.bytesSize));
    expect(calls[0]?.headers.get("x-upload-content-type")).toBe("video/mp4");
    expect(initBody.snippet).toEqual({
      title: "Awesome Short #shorts",
      description: "Awesome short description #shorts",
      tags: ["shorts", "cars"],
      categoryId: "2",
    });
    expect(initBody.status).toEqual({
      privacyStatus: "private",
      publishAt: "2026-12-25T15:00:00.000Z",
      selfDeclaredMadeForKids: false,
    });

    expect(calls[1]?.method).toBe("PUT");
    expect(calls[1]?.headers.get("content-type")).toBe("video/mp4");
    expect(calls[1]?.headers.get("content-length")).toBe(String(media.bytesSize));

    const playlistBody = JSON.parse(String(calls[2]?.body)) as {
      snippet: { playlistId: string; resourceId: { kind: string; videoId: string } };
    };
    expect(playlistBody.snippet).toEqual({
      playlistId: "PL-12345",
      resourceId: {
        kind: "youtube#video",
        videoId: "ytVid99",
      },
    });
  });

  it("propagates uploadLimitExceeded cleanly for classifyPublishError", async () => {
    const fetchImpl: typeof fetch = vi.fn(async () =>
      jsonResponse(
        {
          error: {
            code: 400,
            message: "The user has exceeded the number of videos they may upload. token=yt-secret",
            errors: [
              {
                domain: "youtube.video",
                reason: "uploadLimitExceeded",
                message: "The user has exceeded the number of videos they may upload.",
              },
            ],
          },
        },
        400
      )
    );

    const adapter = new YouTubeAdapter({ fetchImpl });
    let caught: unknown;
    try {
      await adapter.publish({
        platform: "youtube",
        title: "Too many uploads #shorts",
        caption: "Desc #shorts",
        media: makeMedia(),
        credentials: { accessToken: "yt-secret" },
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(PlatformApiError);
    const apiErr = caught as PlatformApiError;
    expect(apiErr.reason).toBe("uploadLimitExceeded");
    expect(apiErr.message).not.toContain("yt-secret");
    const classified = classifyPublishError(apiErr);
    expect(classified.kind).toBe("RETRY_QUOTA_24H");
    expect(classified.errorCode).toBe("YT_UPLOAD_LIMIT_EXCEEDED");
    expect(classified.delayMinutes).toBe(1440);
  });

  it("uploads publicly without publishAt or playlistItems when unscheduled and no playlistId is set", async () => {
    const urlsCalled: string[] = [];
    let initBody: { status: Record<string, unknown> } | undefined;

    const fetchImpl: typeof fetch = vi.fn(async (input, init) => {
      const url = getRequestUrl(input);
      urlsCalled.push(url);
      if (url.includes("uploadType=resumable")) {
        initBody = JSON.parse(String(init?.body)) as { status: Record<string, unknown> };
        return new Response(null, {
          status: 200,
          headers: {
            Location: "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=pub-1",
          },
        });
      }
      if (url.includes("upload_id=pub-1")) {
        return jsonResponse({ id: "ytPub1" });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const adapter = new YouTubeAdapter({ fetchImpl });
    const outcome = await adapter.publish({
      platform: "youtube",
      title: "Immediate short #shorts",
      caption: "Public short #shorts",
      media: makeMedia(),
      credentials: { accessToken: "yt-pub-tok" },
    });

    expect(outcome).toEqual({
      externalId: "ytPub1",
      permalink: "https://youtube.com/shorts/ytPub1",
      simulated: false,
    });
    expect(initBody?.status).toEqual({
      privacyStatus: "public",
      selfDeclaredMadeForKids: false,
    });
    expect(urlsCalled.some((u) => u.includes("playlistItems"))).toBe(false);
  });

  it("returns externalId with WARN log when playlistItems insert fails and sets duplex half for ReadableStream", async () => {
    const logs: Array<{ level: string; message: string }> = [];
    let capturedPutInit: (RequestInit & { duplex?: string }) | undefined;

    const fetchImpl: typeof fetch = vi.fn(async (input, init) => {
      const url = getRequestUrl(input);
      if (url.includes("uploadType=resumable")) {
        return new Response(null, {
          status: 200,
          headers: {
            Location: "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=stream-yt",
          },
        });
      }
      if (url.includes("upload_id=stream-yt")) {
        capturedPutInit = init as RequestInit & { duplex?: string };
        return jsonResponse({ id: "ytStream99" });
      }
      if (url.includes("playlistItems")) {
        return jsonResponse(
          { error: { code: 404, message: "Playlist not found" } },
          404
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([5, 6, 7, 8]));
        controller.close();
      },
    });
    const adapter = new YouTubeAdapter({ fetchImpl });
    const outcome = await adapter.publish({
      platform: "youtube",
      title: "Streamed short #shorts",
      caption: "Streamed short #shorts",
      playlistId: "PL-missing",
      media: makeMedia({ bytesSize: 4, getBody: vi.fn(async () => stream) }),
      credentials: { accessToken: "yt-tok" },
      onLog: (_step, level, message) => {
        logs.push({ level, message });
      },
    });

    expect(outcome).toEqual({
      externalId: "ytStream99",
      permalink: "https://youtube.com/shorts/ytStream99",
      simulated: false,
    });
    expect(capturedPutInit?.duplex).toBe("half");
    expect(logs.some((entry) => entry.level === "WARN" && /playlist/i.test(entry.message))).toBe(
      true
    );
  });
});

describe("safeFetch, safeReadText, and redactSecrets", () => {
  it("redacts raw, URL-encoded, JSON-escaped secrets and sensitive query params while preserving cause.code", async () => {
    const rawSecret = "EAAB/raw+secret=1";
    const jsonEscaped = rawSecret.replaceAll("/", "\\/");
    const encoded = encodeURIComponent(rawSecret);

    const scrubbed = redactSecrets(
      `raw=${rawSecret} esc=${jsonEscaped} enc=${encoded} url=https://r2.example.com/v.mp4?X-Amz-Signature=sig123&fb_exchange_token=fb999&appsecret_proof=proof888&X-Amz-Security-Token=sts777&sig=s1&signature=s2&access_token=tok333`,
      [rawSecret]
    );
    expect(scrubbed).not.toContain(rawSecret);
    expect(scrubbed).not.toContain(jsonEscaped);
    expect(scrubbed).not.toContain(encoded);
    expect(scrubbed).not.toContain("sig123");
    expect(scrubbed).not.toContain("fb999");
    expect(scrubbed).not.toContain("proof888");
    expect(scrubbed).not.toContain("sts777");
    expect(scrubbed).not.toContain("tok333");
    expect(scrubbed).not.toContain("=s1");
    expect(scrubbed).not.toContain("=s2");

    const fetchErr = new TypeError(`fetch failed for ${encoded}?X-Amz-Signature=abc123`);
    (fetchErr as TypeError & { cause: { code: string } }).cause = { code: "ECONNRESET" };
    const failingFetch: typeof fetch = vi.fn(async () => {
      throw fetchErr;
    });

    let caughtFetch: unknown;
    try {
      await safeFetch(failingFetch, "https://example.com", {}, [rawSecret]);
    } catch (err) {
      caughtFetch = err;
    }
    expect(caughtFetch).toBeInstanceOf(PlatformApiError);
    expect((caughtFetch as PlatformApiError).code).toBe("ECONNRESET");
    expect((caughtFetch as PlatformApiError).message).not.toContain(encoded);
    expect((caughtFetch as PlatformApiError).message).not.toContain("abc123");
    expect(classifyPublishError(caughtFetch).kind).toBe("RETRY_TRANSIENT");

    const bodyErr = new Error(`socket dropped reading ${rawSecret}?access_token=secret_q`);
    (bodyErr as Error & { cause: { code: string } }).cause = { code: "ETIMEDOUT" };
    const brokenRes = {
      text: async () => {
        throw bodyErr;
      },
    } as unknown as Response;

    let caughtRead: unknown;
    try {
      await safeReadText(brokenRes, [rawSecret]);
    } catch (err) {
      caughtRead = err;
    }
    expect(caughtRead).toBeInstanceOf(PlatformApiError);
    expect((caughtRead as PlatformApiError).code).toBe("ETIMEDOUT");
    expect((caughtRead as PlatformApiError).message).not.toContain(rawSecret);
    expect((caughtRead as PlatformApiError).message).not.toContain("secret_q");
    expect(classifyPublishError(caughtRead).kind).toBe("RETRY_TRANSIENT");
  });
});

describe("DryRunAdapter and createAdapter", () => {
  it("validates hashtagRule and returns simulated outcome", async () => {
    const logs: string[] = [];
    const adapter = createAdapter("instagram", true);
    expect(adapter).toBeInstanceOf(DryRunAdapter);

    const outcome = await adapter.publish({
      platform: "instagram",
      jobId: "job-abc",
      caption: "Dry run clip #cars #reels #viral #explore #shorts",
      hashtagRule: { maxHashtags: 5, lowercaseOnly: true, exactCount: true },
      media: makeMedia(),
      credentials: {},
      onLog: (_step, _level, message) => {
        logs.push(message);
      },
    });

    expect(outcome).toEqual({
      externalId: "dryrun_instagram_job-abc",
      permalink: "https://autoup.dev/dry-run/instagram/dryrun_instagram_job-abc",
      simulated: true,
    });
    expect(logs.length).toBeGreaterThanOrEqual(1);

    await expect(
      adapter.publish({
        platform: "instagram",
        caption: "Too many #a #b #c #d #e #f",
        hashtagRule: { maxHashtags: 5, lowercaseOnly: true },
        media: makeMedia(),
        credentials: {},
      })
    ).rejects.toThrow(/at most 5/i);

    await expect(
      adapter.publish({
        platform: "instagram",
        caption: "Default rule rejects two tags #one #two",
        media: makeMedia(),
        credentials: {},
      })
    ).rejects.toThrow(/exactly 5 hashtags/i);
  });

  it("constructs concrete adapters when dryRun is false", () => {
    expect(createAdapter("instagram", false)).toBeInstanceOf(InstagramAdapter);
    expect(createAdapter("facebook", false)).toBeInstanceOf(FacebookPageAdapter);
    expect(createAdapter("youtube", false)).toBeInstanceOf(YouTubeAdapter);
  });
});
