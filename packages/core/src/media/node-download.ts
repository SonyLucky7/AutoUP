import { createWriteStream, promises as fs } from "node:fs";
import { dirname } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";

function redactHeaderValues(message: string, headers: Record<string, string>): string {
  let sanitized = message;
  for (const value of Object.values(headers)) {
    if (!value) continue;
    sanitized = sanitized.split(value).join("[REDACTED]");
    const encoded = encodeURIComponent(value);
    if (encoded !== value) {
      sanitized = sanitized.split(encoded).join("[REDACTED]");
    }
  }
  return sanitized;
}

/**
 * Node-only streaming media downloader.
 * Never import this module from Cloudflare Workers edge bundles.
 */
export async function downloadToTempFile(
  url: string,
  headers: Record<string, string>,
  destPath: string,
  fetchImpl: typeof fetch = fetch
): Promise<number> {
  if (!url.trim()) {
    throw new Error("Download URL must not be empty");
  }
  if (!destPath.trim()) {
    throw new Error("Destination path must not be empty");
  }

  let response: Response;
  try {
    response = await fetchImpl(url, { method: "GET", headers });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    throw new Error(`Media download request failed: ${redactHeaderValues(rawMsg, headers)}`);
  }

  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw Object.assign(new Error(`Media download failed with HTTP ${response.status}`), {
      status: response.status,
    });
  }

  if (!response.body) {
    throw new Error("Media download response body is empty");
  }

  await fs.mkdir(dirname(destPath), { recursive: true });

  let bytesWritten = 0;
  const byteCounter = new Transform({
    transform(chunk: Buffer | Uint8Array, _encoding, callback) {
      bytesWritten += chunk.byteLength;
      callback(null, chunk);
    },
  });

  const nodeStream = Readable.fromWeb(response.body as WebReadableStream<Uint8Array>);
  const fileStream = createWriteStream(destPath);

  try {
    await pipeline(nodeStream, byteCounter, fileStream);
  } catch (err) {
    await fs.rm(destPath, { force: true }).catch(() => undefined);
    throw err;
  }

  return bytesWritten;
}
