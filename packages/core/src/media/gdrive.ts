import { createSign } from "node:crypto";
import { naturalCompare } from "./natural-sort.js";
import type { ListedMediaFile, ServiceAccountCredentials } from "./types.js";

const DEFAULT_TOKEN_URI = "https://oauth2.googleapis.com/token";
const DEFAULT_DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.readonly";
const JWT_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:jwt-bearer";
const DRIVE_FILES_API_URL = "https://www.googleapis.com/drive/v3/files";
const RAW_ID_PATTERN = /^[A-Za-z0-9_-]+$/;
const DRIVE_FOLDER_PATH_PATTERN = /^\/drive\/(?:u\/\d+\/)?folders\/([A-Za-z0-9_-]+)(?:\/|$)/;

interface DriveApiFile {
  id?: unknown;
  name?: unknown;
  size?: unknown;
  mimeType?: unknown;
  modifiedTime?: unknown;
}

interface DriveApiListResponse {
  nextPageToken?: unknown;
  files?: unknown;
}

function redactSecrets(message: string, secrets: string[]): string {
  let sanitized = message;
  for (const secret of secrets) {
    if (!secret) continue;
    sanitized = sanitized.split(secret).join("[REDACTED]");
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret) {
      sanitized = sanitized.split(encoded).join("[REDACTED]");
    }
  }
  return sanitized;
}

function base64UrlJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

function validateTokenUri(rawUri: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUri);
  } catch {
    throw new Error("Invalid service account token_uri");
  }
  if (parsed.protocol !== "https:") {
    throw new Error("Service account token_uri must use https:");
  }
  return parsed.toString();
}

export function extractDriveFolderId(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error("Google Drive folder ID or URL must not be empty");
  }

  if (trimmed.includes("://") || trimmed.includes("/")) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new Error("Invalid Google Drive folder URL");
    }

    if (parsed.hostname.toLowerCase() !== "drive.google.com") {
      throw new Error("Google Drive folder URL must use drive.google.com");
    }

    const match = DRIVE_FOLDER_PATH_PATTERN.exec(parsed.pathname);
    if (!match?.[1]) {
      throw new Error("Could not extract folder ID from Google Drive URL");
    }
    return match[1];
  }

  if (!RAW_ID_PATTERN.test(trimmed)) {
    throw new Error("Invalid Google Drive folder ID");
  }

  return trimmed;
}

export async function getServiceAccountAccessToken(
  saJson: ServiceAccountCredentials,
  scope: string = DEFAULT_DRIVE_SCOPE,
  fetchImpl: typeof fetch = fetch
): Promise<string> {
  const clientEmail = saJson.client_email?.trim();
  const rawPrivateKey = saJson.private_key?.trim();
  const normalizedScope = scope.trim();

  if (!clientEmail) {
    throw new Error("Service account client_email is required");
  }
  if (!rawPrivateKey) {
    throw new Error("Service account private_key is required");
  }
  if (!normalizedScope) {
    throw new Error("OAuth scope is required");
  }

  const privateKey = rawPrivateKey.replace(/\\n/g, "\n");
  const tokenUri = validateTokenUri(saJson.token_uri?.trim() || DEFAULT_TOKEN_URI);
  const nowSeconds = Math.floor(Date.now() / 1000);

  const headerB64 = base64UrlJson({ alg: "RS256", typ: "JWT" });
  const claimsB64 = base64UrlJson({
    iss: clientEmail,
    scope: normalizedScope,
    aud: tokenUri,
    iat: nowSeconds,
    exp: nowSeconds + 3600,
  });

  const signingInput = `${headerB64}.${claimsB64}`;
  const signer = createSign("RSA-SHA256");
  signer.update(signingInput);
  signer.end();
  const signature = signer.sign(privateKey, "base64url");
  const assertion = `${signingInput}.${signature}`;

  const secretsToRedact = [assertion, rawPrivateKey, privateKey];
  const body = new URLSearchParams({
    grant_type: JWT_GRANT_TYPE,
    assertion,
  }).toString();

  let response: Response;
  try {
    response = await fetchImpl(tokenUri, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
    });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    throw new Error(`Google OAuth token request failed: ${redactSecrets(rawMsg, secretsToRedact)}`);
  }

  if (!response.ok) {
    const errorText = await response.text().catch(() => "");
    const safeDetail = redactSecrets(errorText, secretsToRedact).slice(0, 300);
    throw new Error(
      `Google OAuth token exchange failed with HTTP ${response.status}${safeDetail ? `: ${safeDetail}` : ""}`
    );
  }

  const payload = (await response.json()) as { access_token?: unknown };
  if (typeof payload.access_token !== "string" || payload.access_token.length === 0) {
    throw new Error("Google OAuth token response did not include an access_token");
  }

  return payload.access_token;
}

export async function listDriveFolderVideos(
  folderIdOrUrl: string,
  accessToken: string,
  fetchImpl: typeof fetch = fetch
): Promise<ListedMediaFile[]> {
  const folderId = extractDriveFolderId(folderIdOrUrl);
  const token = accessToken.trim();
  if (!token) {
    throw new Error("Google Drive access token is required");
  }

  const files: ListedMediaFile[] = [];
  const seenPageTokens = new Set<string>();
  let pageToken: string | undefined;

  do {
    const url = new URL(DRIVE_FILES_API_URL);
    url.searchParams.set(
      "q",
      `'${folderId}' in parents and trashed = false and mimeType contains 'video/'`
    );
    url.searchParams.set("fields", "nextPageToken,files(id,name,size,mimeType,modifiedTime)");
    url.searchParams.set("pageSize", "1000");
    url.searchParams.set("supportsAllDrives", "true");
    url.searchParams.set("includeItemsFromAllDrives", "true");
    if (pageToken) {
      url.searchParams.set("pageToken", pageToken);
    }

    let response: Response;
    try {
      response = await fetchImpl(url.toString(), {
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
      });
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      throw new Error(`Google Drive list request failed: ${redactSecrets(rawMsg, [token])}`);
    }

    if (!response.ok) {
      const errorText = await response.text().catch(() => "");
      const safeDetail = redactSecrets(errorText, [token]).slice(0, 300);
      throw new Error(
        `Google Drive list failed with HTTP ${response.status}${safeDetail ? `: ${safeDetail}` : ""}`
      );
    }

    const data = (await response.json()) as DriveApiListResponse;
    if (Array.isArray(data.files)) {
      for (const rawFile of data.files as DriveApiFile[]) {
        if (!rawFile || typeof rawFile.id !== "string" || typeof rawFile.name !== "string") {
          continue;
        }
        const parsedSize =
          typeof rawFile.size === "number"
            ? rawFile.size
            : typeof rawFile.size === "string"
              ? Number(rawFile.size)
              : 0;

        files.push({
          sourceType: "gdrive",
          sourceKey: rawFile.id,
          filename: rawFile.name,
          bytesSize: Number.isFinite(parsedSize) && parsedSize >= 0 ? parsedSize : 0,
          mimeType:
            typeof rawFile.mimeType === "string" && rawFile.mimeType.length > 0
              ? rawFile.mimeType
              : "application/octet-stream",
          ...(typeof rawFile.modifiedTime === "string" && rawFile.modifiedTime.length > 0
            ? { modifiedTime: rawFile.modifiedTime }
            : {}),
        });
      }
    }

    const next =
      typeof data.nextPageToken === "string" && data.nextPageToken.length > 0
        ? data.nextPageToken
        : undefined;
    if (next && seenPageTokens.has(next)) {
      break;
    }
    if (next) {
      seenPageTokens.add(next);
    }
    pageToken = next;
  } while (pageToken);

  return files.sort((a, b) => naturalCompare(a.filename, b.filename));
}

export function buildDriveMediaDownloadUrl(fileId: string): string {
  const trimmed = fileId.trim();
  if (!trimmed) {
    throw new Error("Google Drive file ID must not be empty");
  }
  return `${DRIVE_FILES_API_URL}/${encodeURIComponent(trimmed)}?alt=media`;
}
