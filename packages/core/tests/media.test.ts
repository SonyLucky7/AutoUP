import { createVerify, generateKeyPairSync } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { S3Client } from "@aws-sdk/client-s3";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as core from "../src/index.js";
import * as media from "../src/media/index.js";
import {
  buildDriveMediaDownloadUrl,
  createR2Client,
  extractDriveFolderId,
  getServiceAccountAccessToken,
  listDriveFolderVideos,
  naturalCompare,
} from "../src/media/index.js";
import { downloadToTempFile } from "../src/media/node-download.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function toUrlString(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

const tempDirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("naturalCompare", () => {
  it("sorts zero-padded and multi-digit numeric filenames naturally", () => {
    expect(["100.mp4", "002.mp4", "010.mp4"].sort(naturalCompare)).toEqual([
      "002.mp4",
      "010.mp4",
      "100.mp4",
    ]);

    expect(["clip_10.mp4", "clip_2.mp4", "clip_20.mp4", "clip_1.mp4"].sort(naturalCompare)).toEqual([
      "clip_1.mp4",
      "clip_2.mp4",
      "clip_10.mp4",
      "clip_20.mp4",
    ]);
  });

  it("handles case-insensitivity, equal numeric values, and very large integers deterministically", () => {
    expect(["Clip_10.mp4", "clip_2.mp4", "CLIP_01.mp4"].sort(naturalCompare)).toEqual([
      "CLIP_01.mp4",
      "clip_2.mp4",
      "Clip_10.mp4",
    ]);

    expect(["2.mp4", "02.mp4"].sort(naturalCompare)).toEqual(["02.mp4", "2.mp4"]);

    expect(
      ["id_900719925474099310.mp4", "id_900719925474099302.mp4"].sort(naturalCompare)
    ).toEqual(["id_900719925474099302.mp4", "id_900719925474099310.mp4"]);
  });
});

describe("extractDriveFolderId", () => {
  it("extracts folder ID from raw IDs and Google Drive folder URLs", () => {
    expect(extractDriveFolderId("1aBcD_eFg-123")).toBe("1aBcD_eFg-123");
    expect(extractDriveFolderId("  1aBcD_eFg-123  ")).toBe("1aBcD_eFg-123");
    expect(extractDriveFolderId("https://drive.google.com/drive/folders/1aBcD_eFg-123")).toBe(
      "1aBcD_eFg-123"
    );
    expect(
      extractDriveFolderId(
        "https://drive.google.com/drive/u/0/folders/1aBcD_eFg-123?usp=sharing&resourcekey=0-xyz"
      )
    ).toBe("1aBcD_eFg-123");
    expect(extractDriveFolderId("https://drive.google.com/drive/u/2/folders/1aBcD_eFg-123/")).toBe(
      "1aBcD_eFg-123"
    );
  });

  it("rejects empty, malformed, non-Google, and non-folder inputs", () => {
    expect(() => extractDriveFolderId("")).toThrow();
    expect(() => extractDriveFolderId("   ")).toThrow();
    expect(() => extractDriveFolderId("bad id with spaces")).toThrow();
    expect(() => extractDriveFolderId("../secret")).toThrow();
    expect(() => extractDriveFolderId("https://evil.example/drive/folders/1aBcD")).toThrow();
    expect(() => extractDriveFolderId("https://drive.google.com/file/d/1aBcD/view")).toThrow();
    expect(() => extractDriveFolderId("https://drive.google.com/drive/folders/")).toThrow();
  });
});

describe("getServiceAccountAccessToken", () => {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });

  it("builds and signs a valid RS256 JWT assertion and exchanges it for an access token", async () => {
    let capturedUrl = "";
    let capturedContentType = "";
    let capturedBody = "";

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      capturedUrl = toUrlString(input);
      const headers = new Headers(init?.headers);
      capturedContentType = headers.get("content-type") ?? "";
      capturedBody = String(init?.body ?? "");
      return jsonResponse({ access_token: "ya29.test-token", token_type: "Bearer", expires_in: 3600 });
    });

    const token = await getServiceAccountAccessToken(
      {
        client_email: "autoup-bot@example.iam.gserviceaccount.com",
        private_key: privateKey.replace(/\n/g, "\\n"),
      },
      undefined,
      fetchMock
    );

    expect(token).toBe("ya29.test-token");
    expect(capturedUrl).toBe("https://oauth2.googleapis.com/token");
    expect(capturedContentType).toContain("application/x-www-form-urlencoded");

    const params = new URLSearchParams(capturedBody);
    expect(params.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");

    const assertion = params.get("assertion") ?? "";
    const parts = assertion.split(".");
    expect(parts).toHaveLength(3);

    const [headerB64, claimsB64, sigB64] = parts;
    const header = JSON.parse(Buffer.from(headerB64, "base64url").toString("utf8")) as {
      alg: string;
      typ: string;
    };
    const claims = JSON.parse(Buffer.from(claimsB64, "base64url").toString("utf8")) as {
      iss: string;
      scope: string;
      aud: string;
      iat: number;
      exp: number;
    };

    expect(header).toEqual({ alg: "RS256", typ: "JWT" });
    expect(claims.iss).toBe("autoup-bot@example.iam.gserviceaccount.com");
    expect(claims.scope).toBe("https://www.googleapis.com/auth/drive.readonly");
    expect(claims.aud).toBe("https://oauth2.googleapis.com/token");
    expect(claims.exp - claims.iat).toBe(3600);

    const verifier = createVerify("RSA-SHA256");
    verifier.update(`${headerB64}.${claimsB64}`);
    verifier.end();
    expect(verifier.verify(publicKey, Buffer.from(sigB64, "base64url"))).toBe(true);
  });

  it("supports custom token_uri and redacts JWT assertion and private key on errors", async () => {
    let sentAssertion = "";
    const httpErrFetch = vi.fn<typeof fetch>(async (input, init) => {
      expect(toUrlString(input)).toBe("https://auth.example.com/oauth2/token");
      const params = new URLSearchParams(String(init?.body ?? ""));
      sentAssertion = params.get("assertion") ?? "";
      return new Response(`invalid_grant for ${sentAssertion} and ${privateKey}`, { status: 400 });
    });

    await expect(
      getServiceAccountAccessToken(
        {
          client_email: "bot@example.iam.gserviceaccount.com",
          private_key: privateKey,
          token_uri: "https://auth.example.com/oauth2/token",
        },
        "https://www.googleapis.com/auth/drive",
        httpErrFetch
      )
    ).rejects.toSatisfy((err: unknown) => {
      const msg = (err as Error).message;
      expect(msg).not.toContain(sentAssertion);
      expect(msg).not.toContain(encodeURIComponent(sentAssertion));
      expect(msg).not.toContain("PRIVATE KEY");
      expect(msg).toContain("400");
      return true;
    });

    let networkAssertion = "";
    const networkErrFetch = vi.fn<typeof fetch>(async (_input, init) => {
      const params = new URLSearchParams(String(init?.body ?? ""));
      networkAssertion = params.get("assertion") ?? "";
      throw new Error(`network fail with ${networkAssertion}`);
    });

    await expect(
      getServiceAccountAccessToken(
        {
          client_email: "bot@example.iam.gserviceaccount.com",
          private_key: privateKey,
        },
        undefined,
        networkErrFetch
      )
    ).rejects.toSatisfy((err: unknown) => {
      const msg = (err as Error).message;
      expect(msg).not.toContain(networkAssertion);
      expect(msg).toContain("[REDACTED]");
      return true;
    });
  });
});

describe("listDriveFolderVideos & buildDriveMediaDownloadUrl", () => {
  it("queries Drive v3 across all pages, accepts folder URLs, and returns naturally sorted files", async () => {
    const requestedUrls: string[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(toUrlString(input));
      requestedUrls.push(url.toString());
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer ya29.drive-secret");
      expect(url.origin + url.pathname).toBe("https://www.googleapis.com/drive/v3/files");
      expect(url.searchParams.get("q")).toBe(
        "'folder_123' in parents and trashed = false and mimeType contains 'video/'"
      );
      expect(url.searchParams.get("supportsAllDrives")).toBe("true");
      expect(url.searchParams.get("includeItemsFromAllDrives")).toBe("true");

      if (!url.searchParams.get("pageToken")) {
        return jsonResponse({
          nextPageToken: "page-2",
          files: [
            {
              id: "file-10",
              name: "clip_10.mp4",
              size: "2048",
              mimeType: "video/mp4",
              modifiedTime: "2026-12-20T12:00:00.000Z",
            },
            {
              id: "file-100",
              name: "clip_100.mov",
              size: "4096",
              mimeType: "video/quicktime",
            },
          ],
        });
      }

      expect(url.searchParams.get("pageToken")).toBe("page-2");
      return jsonResponse({
        files: [
          {
            id: "file-2",
            name: "clip_2.mp4",
            size: "1024",
            mimeType: "video/mp4",
            modifiedTime: "2026-12-19T08:00:00.000Z",
          },
        ],
      });
    });

    const files = await listDriveFolderVideos(
      "https://drive.google.com/drive/u/0/folders/folder_123?usp=sharing",
      "ya29.drive-secret",
      fetchMock
    );

    expect(requestedUrls).toHaveLength(2);
    expect(files).toEqual([
      {
        sourceType: "gdrive",
        sourceKey: "file-2",
        filename: "clip_2.mp4",
        bytesSize: 1024,
        mimeType: "video/mp4",
        modifiedTime: "2026-12-19T08:00:00.000Z",
      },
      {
        sourceType: "gdrive",
        sourceKey: "file-10",
        filename: "clip_10.mp4",
        bytesSize: 2048,
        mimeType: "video/mp4",
        modifiedTime: "2026-12-20T12:00:00.000Z",
      },
      {
        sourceType: "gdrive",
        sourceKey: "file-100",
        filename: "clip_100.mov",
        bytesSize: 4096,
        mimeType: "video/quicktime",
      },
    ]);
  });

  it("redacts access token on Drive API failures", async () => {
    const secret = "ya29.super-secret-drive-token";
    const fetchMock = vi.fn<typeof fetch>(async () =>
      new Response(`Unauthorized token ${secret}`, { status: 401 })
    );

    await expect(listDriveFolderVideos("folder_123", secret, fetchMock)).rejects.toSatisfy(
      (err: unknown) => {
        const msg = (err as Error).message;
        expect(msg).not.toContain(secret);
        expect(msg).toContain("401");
        return true;
      }
    );
  });

  it("builds properly encoded Drive media download URLs and rejects empty file IDs", () => {
    expect(buildDriveMediaDownloadUrl("abc123")).toBe(
      "https://www.googleapis.com/drive/v3/files/abc123?alt=media"
    );
    expect(buildDriveMediaDownloadUrl("id/with?special")).toBe(
      "https://www.googleapis.com/drive/v3/files/id%2Fwith%3Fspecial?alt=media"
    );
    expect(() => buildDriveMediaDownloadUrl("   ")).toThrow();
  });
});

describe("createR2Client", () => {
  const baseConfig = {
    endpoint: "https://acct123.r2.cloudflarestorage.com",
    bucket: "autoup-media",
    accessKeyId: "AKIA_TEST_KEY",
    secretAccessKey: "SECRET_TEST_KEY_1234567890",
  };

  it("generates SigV4 presigned PUT and GET URLs with path-style bucket/key", async () => {
    const r2 = createR2Client(baseConfig);

    const putUrlStr = await r2.presignPutUrl("clips/002.mp4", "video/mp4", 600);
    const putUrl = new URL(putUrlStr);
    expect(putUrl.origin).toBe("https://acct123.r2.cloudflarestorage.com");
    expect(putUrl.pathname).toBe("/autoup-media/clips/002.mp4");
    expect(putUrl.searchParams.get("X-Amz-Algorithm")).toBe("AWS4-HMAC-SHA256");
    expect(putUrl.searchParams.get("X-Amz-Credential")).toContain("AKIA_TEST_KEY/");
    expect(putUrl.searchParams.get("X-Amz-Credential")).toContain("/auto/s3/aws4_request");
    expect(putUrl.searchParams.get("X-Amz-Expires")).toBe("600");
    expect(putUrl.searchParams.get("X-Amz-Signature")).toMatch(/^[a-f0-9]{64}$/);
    expect(putUrl.searchParams.get("X-Amz-SignedHeaders")).toContain("content-type");
    expect(putUrl.searchParams.has("x-amz-checksum-crc32")).toBe(false);
    expect(putUrl.searchParams.has("x-amz-sdk-checksum-algorithm")).toBe(false);

    const getUrlStr = await r2.presignGetUrl("/clips/002.mp4", 120);
    const getUrl = new URL(getUrlStr);
    expect(getUrl.origin).toBe("https://acct123.r2.cloudflarestorage.com");
    expect(getUrl.pathname).toBe("/autoup-media/clips/002.mp4");
    expect(getUrl.searchParams.get("X-Amz-Algorithm")).toBe("AWS4-HMAC-SHA256");
    expect(getUrl.searchParams.get("X-Amz-Expires")).toBe("120");
    expect(getUrl.searchParams.get("X-Amz-Signature")).toMatch(/^[a-f0-9]{64}$/);
    expect(getUrl.searchParams.get("X-Amz-SignedHeaders")).toBe("host");
    expect(r2.getPublicUrl("clips/002.mp4")).toBeNull();
  });

  it("formats publicBaseUrl when configured and preserves presignGetUrl", async () => {
    const r2 = createR2Client({
      ...baseConfig,
      region: "us-east-1",
      publicBaseUrl: "https://cdn.autoup.dev/",
    });

    expect(r2.getPublicUrl("/clips/my video.mp4")).toBe(
      "https://cdn.autoup.dev/clips/my%20video.mp4"
    );

    const getUrl = new URL(await r2.presignGetUrl("clips/001.mp4"));
    expect(getUrl.searchParams.get("X-Amz-Credential")).toContain("/us-east-1/s3/aws4_request");
  });

  it("implements headObject returning metadata, null on 404/NotFound, and rethrowing other errors", async () => {
    const sendSpy = vi.spyOn(S3Client.prototype, "send");
    const r2 = createR2Client(baseConfig);

    sendSpy.mockResolvedValueOnce({
      ContentLength: 55_123,
      ContentType: "video/mp4",
    } as never);
    await expect(r2.headObject("/clips/001.mp4")).resolves.toEqual({
      bytesSize: 55_123,
      contentType: "video/mp4",
    });

    const notFoundErr = Object.assign(new Error("Not found"), {
      name: "NotFound",
      $metadata: { httpStatusCode: 404 },
    });
    sendSpy.mockRejectedValueOnce(notFoundErr);
    await expect(r2.headObject("clips/missing.mp4")).resolves.toBeNull();

    const forbiddenErr = Object.assign(new Error("Forbidden"), {
      name: "AccessDenied",
      $metadata: { httpStatusCode: 403 },
    });
    sendSpy.mockRejectedValueOnce(forbiddenErr);
    await expect(r2.headObject("clips/private.mp4")).rejects.toThrow("Forbidden");
  });
});

describe("downloadToTempFile", () => {
  it("streams response bytes into nested destination path and forwards headers", async () => {
    const dir = mkdtempSync(join(tmpdir(), "autoup-media-test-"));
    tempDirs.push(dir);
    const destPath = join(dir, "nested", "sub", "video.mp4");
    const chunks = [new Uint8Array([1, 2, 3, 4]), new Uint8Array([5, 6, 7, 8, 9])];

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      expect(toUrlString(input)).toBe("https://example.com/media/video.mp4");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer secret-dl");
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(chunk);
          controller.close();
        },
      });
      return new Response(body, { status: 200 });
    });

    const bytes = await downloadToTempFile(
      "https://example.com/media/video.mp4",
      { Authorization: "Bearer secret-dl" },
      destPath,
      fetchMock
    );

    expect(bytes).toBe(9);
    expect(readFileSync(destPath)).toEqual(Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9]));
  });

  it("does not create destination file on HTTP error and redacts header secrets", async () => {
    const dir = mkdtempSync(join(tmpdir(), "autoup-media-test-"));
    tempDirs.push(dir);
    const destPath = join(dir, "fail.mp4");
    const secretHeader = "Bearer super-secret-dl-token";

    const fetchMock = vi.fn<typeof fetch>(async () =>
      new Response(`Denied for ${secretHeader}`, { status: 403 })
    );

    await expect(
      downloadToTempFile(
        "https://example.com/media/fail.mp4",
        { Authorization: secretHeader },
        destPath,
        fetchMock
      )
    ).rejects.toSatisfy((err: unknown) => {
      const msg = (err as Error).message;
      expect(msg).not.toContain(secretHeader);
      expect(msg).toContain("403");
      expect((err as { status?: number }).status).toBe(403);
      return true;
    });

    expect(existsSync(destPath)).toBe(false);
  });

  it("cleans up partial destination file when stream errors mid-download", async () => {
    const dir = mkdtempSync(join(tmpdir(), "autoup-media-test-"));
    tempDirs.push(dir);
    const destPath = join(dir, "partial.mp4");

    const fetchMock = vi.fn<typeof fetch>(async () => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array([1, 2, 3, 4]));
        },
        pull(controller) {
          controller.error(new Error("socket reset"));
        },
      });
      return new Response(body, { status: 200 });
    });

    await expect(
      downloadToTempFile("https://example.com/media/partial.mp4", {}, destPath, fetchMock)
    ).rejects.toThrow("socket reset");

    expect(existsSync(destPath)).toBe(false);
  });
});

describe("exports and edge purity", () => {
  it("re-exports media helpers from root @autoup/core without node-download", () => {
    expect(core.naturalCompare).toBe(naturalCompare);
    expect(core.extractDriveFolderId).toBe(extractDriveFolderId);
    expect(core.getServiceAccountAccessToken).toBe(getServiceAccountAccessToken);
    expect(core.listDriveFolderVideos).toBe(listDriveFolderVideos);
    expect(core.buildDriveMediaDownloadUrl).toBe(buildDriveMediaDownloadUrl);
    expect(core.createR2Client).toBe(createR2Client);

    expect("downloadToTempFile" in core).toBe(false);
    expect("downloadToTempFile" in media).toBe(false);
  });
});
