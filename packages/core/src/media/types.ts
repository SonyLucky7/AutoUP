import type { MediaSourceType } from "../db/schema.js";

export interface ListedMediaFile {
  sourceType: MediaSourceType;
  sourceKey: string;
  filename: string;
  bytesSize: number;
  mimeType: string;
  modifiedTime?: string;
}

export interface ServiceAccountCredentials {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

export interface R2Config {
  endpoint: string;
  region?: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  publicBaseUrl?: string;
}

export interface R2ObjectMetadata {
  bytesSize: number;
  contentType: string;
}

export interface R2MediaHelper {
  presignPutUrl(
    objectKey: string,
    contentType: string,
    expiresInSeconds?: number
  ): Promise<string>;
  presignGetUrl(
    objectKey: string,
    expiresInSeconds?: number
  ): Promise<string>;
  getPublicUrl(objectKey: string): string | null;
  headObject(objectKey: string): Promise<R2ObjectMetadata | null>;
}
