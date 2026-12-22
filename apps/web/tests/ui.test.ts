import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { ConnectionCard } from "@/components/connection-card";
import { LandingView } from "@/components/landing-view";
import { NavShell } from "@/components/nav-shell";
import { SponsorLink } from "@/components/sponsor-link";
import {
  evaluateCaptionStatus,
  formatBytes,
  getJobRowActions,
  getSafeExternalUrl,
  getSafeSponsorUrl,
  getSetupReadiness,
  isAbortError,
  isOAuthReadyForCard,
  parseApiError,
  parseImportCommitResponse,
  type ConnectionDto,
} from "@/lib/ui-helpers";

const ORIGINAL_SPONSOR_URL = process.env.NEXT_PUBLIC_SPONSOR_URL;

afterEach(() => {
  if (ORIGINAL_SPONSOR_URL === undefined) {
    delete process.env.NEXT_PUBLIC_SPONSOR_URL;
  } else {
    process.env.NEXT_PUBLIC_SPONSOR_URL = ORIGINAL_SPONSOR_URL;
  }
});

describe("getSafeSponsorUrl / getSafeExternalUrl", () => {
  it("allows valid https and http URLs only", () => {
    expect(getSafeSponsorUrl("https://github.com/sponsors/autoup")).toBe(
      "https://github.com/sponsors/autoup"
    );
    expect(getSafeSponsorUrl("http://localhost:3000/sponsor")).toBe(
      "http://localhost:3000/sponsor"
    );
    expect(getSafeExternalUrl("https://www.instagram.com/reel/abc123/")).toBe(
      "https://www.instagram.com/reel/abc123/"
    );
  });

  it("rejects empty, malformed, and unsafe protocols", () => {
    expect(getSafeSponsorUrl("")).toBeNull();
    expect(getSafeSponsorUrl("   ")).toBeNull();
    expect(getSafeSponsorUrl(undefined)).toBeNull();
    expect(getSafeSponsorUrl(null)).toBeNull();
    expect(getSafeSponsorUrl("javascript:alert(1)")).toBeNull();
    expect(getSafeSponsorUrl("data:text/html,<script>alert(1)</script>")).toBeNull();
    expect(getSafeSponsorUrl("ftp://example.com")).toBeNull();
    expect(getSafeSponsorUrl("not a url")).toBeNull();
    expect(getSafeExternalUrl("javascript:void(0)")).toBeNull();
  });
});

describe("SponsorLink", () => {
  it("renders a safe external sponsor link when given a valid https URL", () => {
    const html = renderToStaticMarkup(
      createElement(SponsorLink, { sponsorUrl: "https://github.com/sponsors/SonyLucky7" })
    );
    expect(html).toContain("Sponsor autoup.dev");
    expect(html).toContain('href="https://github.com/sponsors/SonyLucky7"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it("renders nothing when sponsorUrl is empty or uses an unsafe protocol", () => {
    expect(renderToStaticMarkup(createElement(SponsorLink, { sponsorUrl: "" }))).toBe("");
    expect(renderToStaticMarkup(createElement(SponsorLink, { sponsorUrl: "   " }))).toBe("");
    expect(
      renderToStaticMarkup(createElement(SponsorLink, { sponsorUrl: "javascript:alert(1)" }))
    ).toBe("");
  });

  it("reads NEXT_PUBLIC_SPONSOR_URL when prop is omitted", () => {
    process.env.NEXT_PUBLIC_SPONSOR_URL = "";
    expect(renderToStaticMarkup(createElement(SponsorLink))).toBe("");

    delete process.env.NEXT_PUBLIC_SPONSOR_URL;
    expect(renderToStaticMarkup(createElement(SponsorLink))).toBe("");

    process.env.NEXT_PUBLIC_SPONSOR_URL = "https://autoup.dev/sponsor";
    const html = renderToStaticMarkup(createElement(SponsorLink));
    expect(html).toContain('href="https://autoup.dev/sponsor"');
    expect(html).toContain("Sponsor autoup.dev");
  });
});

describe("LandingView", () => {
  it("renders autoup.dev open-source Google Drive $0 branding and quickstart with zero paywall or R2 copy", () => {
    const html = renderToStaticMarkup(
      createElement(LandingView, { sponsorUrl: "https://github.com/sponsors/SonyLucky7" })
    );

    expect(html).toContain("autoup.dev");
    expect(html).toContain("Open-source short-form scheduler powered by your own Google Drive");
    expect(html).toContain("MIT");
    expect(html).toContain("$0");
    expect(html).toContain("Google Drive");
    expect(html).toContain("git clone https://github.com/SonyLucky7/AutoUP.git");
    expect(html).toContain("npm run db:bootstrap");
    expect(html).toContain("npm run dev");
    expect(html).not.toContain("docker compose");
    expect(html).toContain('href="/dashboard"');
    expect(html).toContain('href="/login"');
    expect(html).toContain("Sponsor autoup.dev");

    // Zero paywall/pricing/paid-storage/R2 copy
    expect(html).not.toMatch(/\$\s*[1-9]\d*\s*\/\s*(mo|month|yr|year)/i);
    expect(html).not.toMatch(/\b(stripe|checkout|pro plan|upgrade plan|paywall|billing)\b/i);
    expect(html).not.toMatch(/\b(r2 dropzone|upload to r2|cloudflare r2|r2 bucket)\b/i);
  });

  it("omits Sponsor link when sponsorUrl is empty or unsafe", () => {
    const emptyHtml = renderToStaticMarkup(createElement(LandingView, { sponsorUrl: "" }));
    expect(emptyHtml).not.toContain("Sponsor autoup.dev");

    const unsafeHtml = renderToStaticMarkup(
      createElement(LandingView, { sponsorUrl: "javascript:alert(1)" })
    );
    expect(unsafeHtml).not.toContain("Sponsor autoup.dev");
    expect(unsafeHtml).not.toContain("javascript:");
  });
});

describe("NavShell", () => {
  it("renders autoup.dev wordmark, all 4 navigation links, workspace selector, and optional sponsor footer", () => {
    const html = renderToStaticMarkup(
      createElement(NavShell, {
        activePath: "/import",
        sponsorUrl: "https://github.com/sponsors/SonyLucky7",
        workspaces: [
          {
            id: "ws-123",
            name: "Main Channel",
            slug: "main-channel",
            timezone: "Asia/Kolkata",
            dryRun: true,
            hasWebhook: false,
            createdAt: "2026-12-22T00:00:00.000Z",
          },
        ],
        activeWorkspaceId: "ws-123",
        children: createElement("div", null, "Workspace Body"),
      })
    );

    expect(html).toContain("autoup.dev");
    expect(html).toContain('href="/dashboard?workspaceId=ws-123"');
    expect(html).toContain('href="/import?workspaceId=ws-123"');
    expect(html).toContain('href="/connections?workspaceId=ws-123"');
    expect(html).toContain('href="/settings?workspaceId=ws-123"');
    expect(html).toContain("Main Channel");
    expect(html).toContain("Workspace Body");
    expect(html).toContain("Sponsor autoup.dev");
  });

  it("omits sponsor footer when sponsorUrl is empty or unset", () => {
    const html = renderToStaticMarkup(
      createElement(NavShell, {
        activePath: "/dashboard",
        sponsorUrl: "",
        children: createElement("div", null, "Queue"),
      })
    );

    expect(html).toContain('href="/dashboard"');
    expect(html).toContain('href="/import"');
    expect(html).toContain('href="/connections"');
    expect(html).toContain('href="/settings"');
    expect(html).not.toContain("Sponsor autoup.dev");
  });
});

describe("evaluateCaptionStatus", () => {
  it("accepts Instagram captions with exact 5 lowercase hashtags", () => {
    const result = evaluateCaptionStatus({
      platform: "instagram",
      caption: "Daily edit drop.\n\n#reels #viral #trending #explore #shorts",
      maxHashtags: 5,
      lowercaseTagsOnly: true,
    });

    expect(result.valid).toBe(true);
    expect(result.hashtagCount).toBe(5);
    expect(result.uppercaseTags).toEqual([]);
    expect(result.badgeText).toBe("5/5 lowercase tags OK");
    expect(result.error).toBeNull();
  });

  it("flags Instagram captions with wrong hashtag count", () => {
    const tooFew = evaluateCaptionStatus({
      platform: "instagram",
      caption: "Short clip #reels #viral #shorts",
      maxHashtags: 5,
      lowercaseTagsOnly: true,
    });
    expect(tooFew.valid).toBe(false);
    expect(tooFew.hashtagCount).toBe(3);
    expect(tooFew.error).toContain("5");

    const tooMany = evaluateCaptionStatus({
      platform: "instagram",
      caption: "Clip #one #two #three #four #five #six",
      maxHashtags: 5,
      lowercaseTagsOnly: true,
    });
    expect(tooMany.valid).toBe(false);
    expect(tooMany.hashtagCount).toBe(6);
    expect(tooMany.error).toContain("5");
  });

  it("flags uppercase Instagram hashtags when lowercaseTagsOnly is true, allows when false", () => {
    const strict = evaluateCaptionStatus({
      platform: "instagram",
      caption: "Clip #reels #Tech #viral #explore #shorts",
      maxHashtags: 5,
      lowercaseTagsOnly: true,
    });
    expect(strict.valid).toBe(false);
    expect(strict.uppercaseTags).toEqual(["#Tech"]);
    expect(strict.error).toContain("#Tech");

    const relaxed = evaluateCaptionStatus({
      platform: "instagram",
      caption: "Clip #reels #Tech #viral #explore #shorts",
      maxHashtags: 5,
      lowercaseTagsOnly: false,
    });
    expect(relaxed.valid).toBe(true);
    expect(relaxed.error).toBeNull();
  });

  it("evaluates YouTube title length <= 100 chars and flexible hashtag count", () => {
    const okTitle = "Quick tip for clean TypeScript APIs #shorts";
    const ok = evaluateCaptionStatus({
      platform: "youtube",
      title: okTitle,
      caption: "Watch till the end #shorts #typescript",
      maxHashtags: 5,
      lowercaseTagsOnly: true,
    });
    expect(ok.valid).toBe(true);
    expect(ok.titleValid).toBe(true);
    expect(ok.titleLength).toBe(okTitle.length);
    expect(ok.titleLimit).toBe(100);
    expect(ok.titleBadgeText).toBe(`${okTitle.length}/100 chars`);

    const longTitle = "A".repeat(101);
    const bad = evaluateCaptionStatus({
      platform: "youtube",
      title: longTitle,
      caption: "Watch #shorts",
      maxHashtags: 5,
      lowercaseTagsOnly: true,
    });
    expect(bad.valid).toBe(false);
    expect(bad.titleValid).toBe(false);
    expect(bad.titleLength).toBe(101);
    expect(bad.error).toContain("100");
  });

  it("allows Facebook captions up to maxHashtags and flags overflow", () => {
    const ok = evaluateCaptionStatus({
      platform: "facebook",
      caption: "New reel #reels #shorts",
      maxHashtags: 5,
      lowercaseTagsOnly: true,
    });
    expect(ok.valid).toBe(true);

    const bad = evaluateCaptionStatus({
      platform: "facebook",
      caption: "#a #b #c #d #e #f",
      maxHashtags: 5,
      lowercaseTagsOnly: true,
    });
    expect(bad.valid).toBe(false);
    expect(bad.hashtagCount).toBe(6);
  });
});

describe("getJobRowActions", () => {
  it("never shows Retry or Reconnect & Retry on PUBLISHED, QUEUED, or RUNNING jobs even if connection needs action", () => {
    expect(getJobRowActions("PUBLISHED", "NEEDS_ACTION")).toEqual({
      canRunNow: false,
      canRetry: false,
      showReconnect: false,
    });
    expect(getJobRowActions("QUEUED", "NEEDS_ACTION")).toEqual({
      canRunNow: true,
      canRetry: false,
      showReconnect: false,
    });
    expect(getJobRowActions("RUNNING", "NEEDS_ACTION")).toEqual({
      canRunNow: false,
      canRetry: false,
      showReconnect: false,
    });
  });

  it("shows Retry on FAILED/RETRY/NEEDS_ACTION and gates Reconnect & Retry appropriately", () => {
    expect(getJobRowActions("NEEDS_ACTION", "NEEDS_ACTION")).toEqual({
      canRunNow: false,
      canRetry: true,
      showReconnect: true,
    });
    expect(getJobRowActions("NEEDS_ACTION", "CONNECTED")).toEqual({
      canRunNow: false,
      canRetry: true,
      showReconnect: true,
    });
    expect(getJobRowActions("FAILED", "NEEDS_ACTION")).toEqual({
      canRunNow: false,
      canRetry: true,
      showReconnect: true,
    });
    expect(getJobRowActions("FAILED", "CONNECTED")).toEqual({
      canRunNow: false,
      canRetry: true,
      showReconnect: false,
    });
    expect(getJobRowActions("RETRY", "CONNECTED")).toEqual({
      canRunNow: true,
      canRetry: true,
      showReconnect: false,
    });
  });
});

describe("parseImportCommitResponse / isAbortError / formatBytes / parseApiError", () => {
  it("accepts valid import commit summaries and rejects malformed responses", () => {
    expect(
      parseImportCommitResponse({ assetsCreated: 2, jobsCreated: 4, skippedDuplicates: 1 })
    ).toEqual({ assetsCreated: 2, jobsCreated: 4, skippedDuplicates: 1 });

    expect(parseImportCommitResponse(null)).toBeNull();
    expect(parseImportCommitResponse({})).toBeNull();
    expect(
      parseImportCommitResponse({ assetsCreated: 2, jobsCreated: "4", skippedDuplicates: 0 })
    ).toBeNull();
    expect(
      parseImportCommitResponse({ assetsCreated: 2, jobsCreated: 4, skippedDuplicates: undefined })
    ).toBeNull();
  });

  it("detects AbortError instances cleanly", () => {
    const abortErr = new Error("aborted");
    abortErr.name = "AbortError";
    expect(isAbortError(abortErr)).toBe(true);
    expect(isAbortError(new Error("network"))).toBe(false);
    expect(isAbortError({ name: "AbortError" })).toBe(false);
  });

  it("formats byte sizes and extracts API error strings", () => {
    expect(formatBytes(0)).toBe("—");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
    expect(formatBytes(2 * 1024 * 1024 * 1024)).toBe("2.00 GB");

    expect(parseApiError({ error: "Bad request" }, "fallback")).toBe("Bad request");
    expect(parseApiError({ error: "   " }, "fallback")).toBe("fallback");
    expect(parseApiError(null, "fallback")).toBe("fallback");
  });
});

describe("BYOK setup readiness and ConnectionCard wizard", () => {
  const baseConn = (overrides: Partial<ConnectionDto>): ConnectionDto => ({
    id: "conn-1",
    workspaceId: "ws-1",
    platform: "gdrive",
    authMode: "service_account",
    status: "CONNECTED",
    accountLabel: "Drive SA",
    externalAccountId: "sa@test.iam.gserviceaccount.com",
    tokenExpiresAt: null,
    lastError: null,
    hasByokAppConfig: false,
    updatedAt: "2026-12-22T00:00:00.000Z",
    ...overrides,
  });

  it("computes 2-step setup readiness accurately and ignores non-connected rows", () => {
    expect(getSetupReadiness([])).toEqual({
      hasDrive: false,
      hasPublisher: false,
      connectedPublishers: [],
      completedSteps: 0,
      totalSteps: 2,
      readyToImport: false,
    });

    expect(
      getSetupReadiness([
        baseConn({ platform: "gdrive", status: "CONNECTED" }),
        baseConn({ id: "conn-2", platform: "youtube", status: "NEEDS_ACTION" }),
      ])
    ).toEqual({
      hasDrive: true,
      hasPublisher: false,
      connectedPublishers: [],
      completedSteps: 1,
      totalSteps: 2,
      readyToImport: false,
    });

    expect(
      getSetupReadiness([
        baseConn({ platform: "gdrive", status: "CONNECTED" }),
        baseConn({ id: "conn-2", platform: "youtube", status: "CONNECTED" }),
        baseConn({ id: "conn-3", platform: "instagram", status: "CONNECTED" }),
      ])
    ).toEqual({
      hasDrive: true,
      hasPublisher: true,
      connectedPublishers: ["instagram", "youtube"],
      completedSteps: 2,
      totalSteps: 2,
      readyToImport: true,
    });
  });

  it("gates OAuth readiness cleanly between BYOK keys and server OAuth env", () => {
    expect(isOAuthReadyForCard("google", undefined, { google: false, meta: false })).toBe(false);
    expect(isOAuthReadyForCard("google", undefined, { google: true, meta: false })).toBe(true);
    expect(
      isOAuthReadyForCard("google", baseConn({ platform: "youtube", hasByokAppConfig: true }), {
        google: false,
        meta: false,
      })
    ).toBe(true);
    expect(isOAuthReadyForCard(undefined, undefined, { google: true, meta: true })).toBe(false);
  });

  it("renders BYOK-first guided setup with copyable Redirect URI instead of a broken OAuth link", () => {
    const html = renderToStaticMarkup(
      createElement(ConnectionCard, {
        config: {
          platform: "youtube",
          title: "YouTube Shorts",
          description: "Upload Shorts",
          oauthProvider: "google",
          oauthLabel: "Authorize YouTube",
        },
        workspaceId: "ws-123",
        serverOAuthReady: false,
        redirectUri: "https://app.autoupdev.workers.dev/api/oauth/google/callback",
        defaultOpen: true,
        onSave: async () => {},
        onDisconnect: async () => {},
      })
    );

    expect(html).toContain("Set up &amp; Connect");
    expect(html).not.toContain("/api/oauth/google/start");
    expect(html).toContain("https://app.autoupdev.workers.dev/api/oauth/google/callback");
    expect(html).toContain("Step 1: Save OAuth Keys");
    expect(html).toContain("Test users");

    const readyHtml = renderToStaticMarkup(
      createElement(ConnectionCard, {
        config: {
          platform: "youtube",
          title: "YouTube Shorts",
          description: "Upload Shorts",
          oauthProvider: "google",
          oauthLabel: "Authorize YouTube",
        },
        workspaceId: "ws-123",
        connection: baseConn({
          platform: "youtube",
          status: "DISCONNECTED",
          hasByokAppConfig: true,
        }),
        serverOAuthReady: false,
        redirectUri: "https://app.autoupdev.workers.dev/api/oauth/google/callback",
        defaultOpen: true,
        onSave: async () => {},
        onDisconnect: async () => {},
      })
    );

    expect(readyHtml).toContain("BYOK OAuth Ready");
    expect(readyHtml).toContain("/api/oauth/google/start?workspaceId=ws-123&amp;platform=youtube");
    expect(readyHtml).toContain("Step 2: Authorize YouTube");
  });
});
