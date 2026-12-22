import { describe, expect, it } from "vitest";
import {
  classifyPublishError,
  computeSequentialSlots,
  formatLocalDateTimeInTz,
  retryBackoffMinutes,
  zonedDateTimeToUtc,
} from "../src/scheduler/index.js";

describe("formatLocalDateTimeInTz", () => {
  it("formats UTC instants into Asia/Kolkata wall clock without hardcoded offsets", () => {
    expect(formatLocalDateTimeInTz(new Date("2026-12-22T07:00:00.000Z"), "Asia/Kolkata")).toEqual({
      dateStr: "2026-12-22",
      timeStr: "12:30",
    });
    expect(formatLocalDateTimeInTz(new Date("2026-12-22T15:00:00.000Z"), "Asia/Kolkata")).toEqual({
      dateStr: "2026-12-22",
      timeStr: "20:30",
    });
    expect(formatLocalDateTimeInTz(new Date("2026-12-22T20:30:00.000Z"), "Asia/Kolkata")).toEqual({
      dateStr: "2026-12-23",
      timeStr: "02:00",
    });
  });

  it("formats midnight as 00:00 in 24-hour zero-padded format", () => {
    expect(formatLocalDateTimeInTz(new Date("2026-12-22T00:00:00.000Z"), "UTC")).toEqual({
      dateStr: "2026-12-22",
      timeStr: "00:00",
    });
  });

  it("throws on invalid dates or time zones", () => {
    expect(() => formatLocalDateTimeInTz(new Date("invalid"), "UTC")).toThrow(RangeError);
    expect(() => formatLocalDateTimeInTz(new Date("2026-12-22T00:00:00.000Z"), "Mars/Olympus")).toThrow(
      RangeError
    );
  });
});

describe("zonedDateTimeToUtc", () => {
  it("converts Asia/Kolkata wall-clock times accurately (UTC+05:30)", () => {
    expect(zonedDateTimeToUtc("2026-12-22", "12:30", "Asia/Kolkata").toISOString()).toBe(
      "2026-12-22T07:00:00.000Z"
    );
    expect(zonedDateTimeToUtc("2026-12-22", "20:30", "Asia/Kolkata").toISOString()).toBe(
      "2026-12-22T15:00:00.000Z"
    );
    expect(zonedDateTimeToUtc("2026-12-22", "02:00", "Asia/Kolkata").toISOString()).toBe(
      "2026-12-21T20:30:00.000Z"
    );
  });

  it("handles America/New_York standard, daylight, spring-forward, and fall-back boundaries", () => {
    // EST (UTC-5) and EDT (UTC-4)
    expect(zonedDateTimeToUtc("2026-01-15", "12:30", "America/New_York").toISOString()).toBe(
      "2026-01-15T17:30:00.000Z"
    );
    expect(zonedDateTimeToUtc("2026-07-15", "12:30", "America/New_York").toISOString()).toBe(
      "2026-07-15T16:30:00.000Z"
    );

    // Spring forward: 2026-03-08 02:00 EST -> 03:00 EDT (07:00 UTC)
    expect(zonedDateTimeToUtc("2026-03-08", "01:30", "America/New_York").toISOString()).toBe(
      "2026-03-08T06:30:00.000Z"
    );
    expect(zonedDateTimeToUtc("2026-03-08", "03:30", "America/New_York").toISOString()).toBe(
      "2026-03-08T07:30:00.000Z"
    );
    // Non-existent gap time resolves forward to 03:30 EDT (compatible disambiguation)
    expect(zonedDateTimeToUtc("2026-03-08", "02:30", "America/New_York").toISOString()).toBe(
      "2026-03-08T07:30:00.000Z"
    );

    // Fall back: 2026-11-01 02:00 EDT -> 01:00 EST (06:00 UTC)
    expect(zonedDateTimeToUtc("2026-11-01", "00:30", "America/New_York").toISOString()).toBe(
      "2026-11-01T04:30:00.000Z"
    );
    expect(zonedDateTimeToUtc("2026-11-01", "01:30", "America/New_York").toISOString()).toBe(
      "2026-11-01T05:30:00.000Z"
    );
    expect(zonedDateTimeToUtc("2026-11-01", "02:30", "America/New_York").toISOString()).toBe(
      "2026-11-01T07:30:00.000Z"
    );
  });

  it("rejects invalid date or time strings", () => {
    expect(() => zonedDateTimeToUtc("2026-02-30", "12:00", "UTC")).toThrow(RangeError);
    expect(() => zonedDateTimeToUtc("2026-13-01", "12:00", "UTC")).toThrow(RangeError);
    expect(() => zonedDateTimeToUtc("2026-12-22", "24:00", "UTC")).toThrow(RangeError);
    expect(() => zonedDateTimeToUtc("2026-12-22", "9:30", "UTC")).toThrow(RangeError);
    expect(() => zonedDateTimeToUtc("2026-12-22", "12:60", "UTC")).toThrow(RangeError);
  });
});

describe("computeSequentialSlots", () => {
  it("generates sequential IST slots, sorts dailyTimes, and skips occupied and past/equal slots", () => {
    const slots = computeSequentialSlots({
      count: 4,
      dailyTimes: ["20:30", "12:30", "12:30"],
      timeZone: "Asia/Kolkata",
      startAfter: new Date("2026-12-22T07:00:00.000Z"), // exactly 2026-12-22 12:30 IST
      occupiedSlotKeys: new Set(["2026-12-23 12:30"]),
    });

    expect(slots).toEqual([
      {
        slotKey: "2026-12-22 20:30",
        scheduledAt: new Date("2026-12-22T15:00:00.000Z"),
      },
      {
        slotKey: "2026-12-23 20:30",
        scheduledAt: new Date("2026-12-23T15:00:00.000Z"),
      },
      {
        slotKey: "2026-12-24 12:30",
        scheduledAt: new Date("2026-12-24T07:00:00.000Z"),
      },
      {
        slotKey: "2026-12-24 20:30",
        scheduledAt: new Date("2026-12-24T15:00:00.000Z"),
      },
    ]);
  });

  it("rolls across year boundaries cleanly", () => {
    const slots = computeSequentialSlots({
      count: 2,
      dailyTimes: ["12:30", "20:30"],
      timeZone: "Asia/Kolkata",
      startAfter: new Date("2026-12-31T10:00:00.000Z"), // 2026-12-31 15:30 IST
    });

    expect(slots).toEqual([
      {
        slotKey: "2026-12-31 20:30",
        scheduledAt: new Date("2026-12-31T15:00:00.000Z"),
      },
      {
        slotKey: "2027-01-01 12:30",
        scheduledAt: new Date("2027-01-01T07:00:00.000Z"),
      },
    ]);
  });

  it("returns empty array when count is 0 and validates bounds and dailyTimes", () => {
    expect(
      computeSequentialSlots({
        count: 0,
        dailyTimes: ["12:30"],
        timeZone: "Asia/Kolkata",
        startAfter: new Date("2026-12-22T00:00:00.000Z"),
      })
    ).toEqual([]);

    expect(() =>
      computeSequentialSlots({
        count: -1,
        dailyTimes: ["12:30"],
        timeZone: "UTC",
      })
    ).toThrow(RangeError);

    expect(() =>
      computeSequentialSlots({
        count: 1.5,
        dailyTimes: ["12:30"],
        timeZone: "UTC",
      })
    ).toThrow(RangeError);

    expect(() =>
      computeSequentialSlots({
        count: 1,
        dailyTimes: [],
        timeZone: "UTC",
      })
    ).toThrow(RangeError);

    expect(() =>
      computeSequentialSlots({
        count: 1,
        dailyTimes: ["9:00"],
        timeZone: "UTC",
      })
    ).toThrow(RangeError);
  });
});

describe("retryBackoffMinutes", () => {
  it("returns [2, 10, 30] minute backoff schedule clamped at bounds", () => {
    expect(retryBackoffMinutes(0)).toBe(2);
    expect(retryBackoffMinutes(1)).toBe(10);
    expect(retryBackoffMinutes(2)).toBe(30);
    expect(retryBackoffMinutes(5)).toBe(30);
    expect(retryBackoffMinutes(-1)).toBe(2);
  });
});

describe("classifyPublishError", () => {
  it("classifies Meta security checkpoint 5258005 as PAUSE_NEEDS_ACTION from object, JSON, or message", () => {
    const fromObj = classifyPublishError({
      status: 400,
      error: {
        code: 190,
        error_subcode: 5258005,
        type: "OAuthException",
        message: "Error validating access token",
      },
    });
    expect(fromObj.kind).toBe("PAUSE_NEEDS_ACTION");
    expect(fromObj.delayMinutes).toBe(0);
    expect(fromObj.errorCode).toContain("5258005");
    expect(fromObj.actionHint.toLowerCase()).toContain("checkpoint");

    const fromJson = classifyPublishError(JSON.stringify({ error_subcode: 5258005 }));
    expect(fromJson.kind).toBe("PAUSE_NEEDS_ACTION");
    expect(fromJson.actionHint.toLowerCase()).toContain("checkpoint");

    const fromErr = classifyPublishError(new Error("Meta rejected token with subcode 5258005"));
    expect(fromErr.kind).toBe("PAUSE_NEEDS_ACTION");
    expect(fromErr.errorCode).toContain("5258005");
  });

  it("classifies Meta auth/OAuth/permission and HTTP 401/403 errors as PAUSE_NEEDS_ACTION", () => {
    expect(classifyPublishError({ code: 190, message: "Session has expired" }).kind).toBe(
      "PAUSE_NEEDS_ACTION"
    );
    expect(
      classifyPublishError({
        error: { code: 102, type: "OAuthException", message: "API Session expired" },
      }).kind
    ).toBe("PAUSE_NEEDS_ACTION");
    expect(classifyPublishError({ reason: "invalid_grant", message: "Token revoked" }).kind).toBe(
      "PAUSE_NEEDS_ACTION"
    );
    expect(
      classifyPublishError(new Error("Missing required permission pages_manage_posts")).kind
    ).toBe("PAUSE_NEEDS_ACTION");
    expect(classifyPublishError({ status: 401, message: "Unauthorized" }).kind).toBe(
      "PAUSE_NEEDS_ACTION"
    );
    expect(classifyPublishError({ status: 403, message: "Forbidden" }).kind).toBe(
      "PAUSE_NEEDS_ACTION"
    );
  });

  it("classifies YouTube uploadLimitExceeded and quotaExceeded as RETRY_QUOTA_24H (1440m) even on HTTP 400/403", () => {
    const uploadLimit = classifyPublishError({
      status: 400,
      reason: "uploadLimitExceeded",
      message: "The user has exceeded the number of videos they may upload.",
    });
    expect(uploadLimit.kind).toBe("RETRY_QUOTA_24H");
    expect(uploadLimit.delayMinutes).toBe(1440);

    const quota = classifyPublishError({
      status: 403,
      error: {
        errors: [{ reason: "quotaExceeded", message: "Daily quota exceeded" }],
      },
    });
    expect(quota.kind).toBe("RETRY_QUOTA_24H");
    expect(quota.delayMinutes).toBe(1440);
  });

  it("classifies Meta 2207077, ProcessingFailedError, tunnel timeout, HTTP 429/5xx, and network errors as RETRY_TRANSIENT with attempt backoff", () => {
    const mediaErr = classifyPublishError({ status: 400, code: 2207077, message: "Retry later" }, 0);
    expect(mediaErr.kind).toBe("RETRY_TRANSIENT");
    expect(mediaErr.delayMinutes).toBe(2);

    const procErr = classifyPublishError(new Error("ProcessingFailedError during reel poll"), 1);
    expect(procErr.kind).toBe("RETRY_TRANSIENT");
    expect(procErr.delayMinutes).toBe(10);

    const tunnelErr = classifyPublishError(new Error("tunnel readiness timeout after 60s"), 2);
    expect(tunnelErr.kind).toBe("RETRY_TRANSIENT");
    expect(tunnelErr.delayMinutes).toBe(30);

    const rateLimit = classifyPublishError({ status: 429, message: "Too Many Requests" }, 0);
    expect(rateLimit.kind).toBe("RETRY_TRANSIENT");
    expect(rateLimit.delayMinutes).toBe(2);

    const http503 = classifyPublishError({ status: 503, message: "Service Unavailable" }, 1);
    expect(http503.kind).toBe("RETRY_TRANSIENT");
    expect(http503.errorCode).toBe("HTTP_503");
    expect(http503.delayMinutes).toBe(10);

    const http503Text = classifyPublishError(new Error("HTTP 503 Service Unavailable"));
    expect(http503Text.kind).toBe("RETRY_TRANSIENT");
    expect(http503Text.errorCode).toBe("HTTP_503");

    expect(classifyPublishError({ code: "ECONNRESET", message: "read ECONNRESET" }).kind).toBe(
      "RETRY_TRANSIENT"
    );
    expect(classifyPublishError(new Error("fetch failed: ETIMEDOUT")).kind).toBe("RETRY_TRANSIENT");
  });

  it("classifies transient OAuthException code 2 as RETRY_TRANSIENT when not an auth failure", () => {
    const transient = classifyPublishError({
      status: 500,
      error: { code: 2, type: "OAuthException", message: "An unexpected error has occurred" },
    });
    expect(transient.kind).toBe("RETRY_TRANSIENT");
  });

  it("classifies invalid media, missing asset, and non-retriable 400 validation errors as FAILED_PERMANENT", () => {
    const badMedia = classifyPublishError({ status: 400, message: "Unsupported video codec" });
    expect(badMedia.kind).toBe("FAILED_PERMANENT");
    expect(badMedia.delayMinutes).toBe(0);

    expect(classifyPublishError(new Error("Missing asset file in storage")).kind).toBe(
      "FAILED_PERMANENT"
    );
    expect(classifyPublishError({ status: 400, message: "Invalid parameter: caption" }).kind).toBe(
      "FAILED_PERMANENT"
    );
    expect(classifyPublishError(new Error("Unexpected schema mismatch")).kind).toBe(
      "FAILED_PERMANENT"
    );
  });

  it("handles JSON-stringified error inside Error.message", () => {
    const wrapped = new Error(
      `Graph API error: ${JSON.stringify({
        error: { code: 190, message: "Invalid OAuth access token" },
      })}`
    );
    expect(classifyPublishError(wrapped).kind).toBe("PAUSE_NEEDS_ACTION");
  });

  it("classifies RFC 6749 string error with error_description and error_message as PAUSE_NEEDS_ACTION", () => {
    const rfcError = classifyPublishError({
      status: 400,
      error: "invalid_grant",
      error_description: "Token has been expired or revoked.",
    });
    expect(rfcError.kind).toBe("PAUSE_NEEDS_ACTION");
    expect(rfcError.delayMinutes).toBe(0);
    expect(rfcError.errorCode).toBe("OAUTH_INVALID_GRANT");

    const withErrorMessage = classifyPublishError({
      status: 400,
      error: "access_denied",
      error_message: "Missing required permission pages_manage_posts",
    });
    expect(withErrorMessage.kind).toBe("PAUSE_NEEDS_ACTION");
    expect(withErrorMessage.errorCode).toBe("META_MISSING_PERMISSION");
  });

  it("detects nested platform code/subcode even when an outer wrapper has its own code", () => {
    const wrapped190 = classifyPublishError({
      code: "ERR_BAD_REQUEST",
      status: 400,
      response: {
        data: {
          error: {
            code: 190,
            type: "OAuthException",
            message: "Malformed access token",
          },
        },
      },
    });
    expect(wrapped190.kind).toBe("PAUSE_NEEDS_ACTION");
    expect(wrapped190.errorCode).toBe("META_AUTH_190");

    const wrappedCheckpoint = classifyPublishError({
      code: "ERR_BAD_REQUEST",
      status: 400,
      response: {
        data: {
          error: {
            code: 190,
            error_subcode: 5258005,
            type: "OAuthException",
            message: "Security checkpoint required",
          },
        },
      },
    });
    expect(wrappedCheckpoint.kind).toBe("PAUSE_NEEDS_ACTION");
    expect(wrappedCheckpoint.errorCode).toBe("META_SECURITY_CHECKPOINT_5258005");

    const multiErrors = classifyPublishError({
      status: 403,
      errors: [
        { reason: "forbidden", message: "First error" },
        { reason: "quotaExceeded", message: "Daily quota exceeded" },
      ],
    });
    expect(multiErrors.kind).toBe("RETRY_QUOTA_24H");
    expect(multiErrors.delayMinutes).toBe(1440);
  });
});
