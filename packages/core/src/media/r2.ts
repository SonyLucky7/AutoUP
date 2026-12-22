import {
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { R2Config, R2MediaHelper, R2ObjectMetadata } from "./types.js";

const DEFAULT_PRESIGN_EXPIRY_SECONDS = 900;
const MAX_PRESIGN_EXPIRY_SECONDS = 604_800;

function normalizeObjectKey(objectKey: string): string {
  const key = objectKey.replace(/^\/+/, "");
  if (!key) {
    throw new Error("R2 object key must not be empty");
  }
  return key;
}

function validateExpirySeconds(expiresInSeconds: number): number {
  if (
    !Number.isInteger(expiresInSeconds) ||
    expiresInSeconds <= 0 ||
    expiresInSeconds > MAX_PRESIGN_EXPIRY_SECONDS
  ) {
    throw new RangeError(
      `Presign expiration must be an integer between 1 and ${MAX_PRESIGN_EXPIRY_SECONDS} seconds`
    );
  }
  return expiresInSeconds;
}

function isNotFoundError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const candidate = err as {
    name?: unknown;
    $metadata?: { httpStatusCode?: unknown };
  };
  return (
    candidate.name === "NotFound" ||
    candidate.name === "NoSuchKey" ||
    candidate.$metadata?.httpStatusCode === 404
  );
}

export function createR2Client(cfg: R2Config): R2MediaHelper {
  const endpoint = cfg.endpoint?.trim();
  const bucket = cfg.bucket?.trim();
  const accessKeyId = cfg.accessKeyId?.trim();
  const secretAccessKey = cfg.secretAccessKey?.trim();
  const region = cfg.region?.trim() || "auto";
  const publicBaseUrl = cfg.publicBaseUrl?.trim().replace(/\/+$/, "") || null;

  if (!endpoint) throw new Error("R2 endpoint is required");
  if (!bucket) throw new Error("R2 bucket is required");
  if (!accessKeyId) throw new Error("R2 accessKeyId is required");
  if (!secretAccessKey) throw new Error("R2 secretAccessKey is required");

  const client = new S3Client({
    region,
    endpoint,
    forcePathStyle: true,
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    credentials: { accessKeyId, secretAccessKey },
  });

  return {
    async presignPutUrl(
      objectKey: string,
      contentType: string,
      expiresInSeconds: number = DEFAULT_PRESIGN_EXPIRY_SECONDS
    ): Promise<string> {
      const key = normalizeObjectKey(objectKey);
      const expiresIn = validateExpirySeconds(expiresInSeconds);
      const command = new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        ContentType: contentType,
      });
      return getSignedUrl(client, command, {
        expiresIn,
        signableHeaders: new Set(["content-type"]),
      });
    },

    async presignGetUrl(
      objectKey: string,
      expiresInSeconds: number = DEFAULT_PRESIGN_EXPIRY_SECONDS
    ): Promise<string> {
      const key = normalizeObjectKey(objectKey);
      const expiresIn = validateExpirySeconds(expiresInSeconds);
      const command = new GetObjectCommand({
        Bucket: bucket,
        Key: key,
      });
      return getSignedUrl(client, command, { expiresIn });
    },

    getPublicUrl(objectKey: string): string | null {
      if (!publicBaseUrl) return null;
      const key = normalizeObjectKey(objectKey);
      const encodedPath = key.split("/").map(encodeURIComponent).join("/");
      return `${publicBaseUrl}/${encodedPath}`;
    },

    async headObject(objectKey: string): Promise<R2ObjectMetadata | null> {
      const key = normalizeObjectKey(objectKey);
      try {
        const res = await client.send(
          new HeadObjectCommand({
            Bucket: bucket,
            Key: key,
          })
        );
        return {
          bytesSize: res.ContentLength ?? 0,
          contentType: res.ContentType ?? "application/octet-stream",
        };
      } catch (err) {
        if (isNotFoundError(err)) return null;
        throw err;
      }
    },
  };
}
