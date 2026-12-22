import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";

export interface CryptoVault {
  encryptJson<T>(value: T): string;
  decryptJson<T>(encoded: string): T;
}

const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const BASE64URL_RE = /^[A-Za-z0-9_-]*$/;
const GCM_IV_LENGTH = 12;
const GCM_AUTH_TAG_LENGTH = 16;

function normalizeMasterKey(rawKey: string): Buffer {
  const trimmed = rawKey.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, "hex");
  }
  if (trimmed.length > 0 && BASE64_RE.test(trimmed)) {
    const b64 = Buffer.from(trimmed, "base64");
    if (b64.length === 32 && b64.toString("base64") === trimmed) {
      return b64;
    }
  }
  throw new Error("AUTOUP_MASTER_KEY must be a 64-char hex or 32-byte base64 key");
}

export function createCryptoVault(masterKey: string): CryptoVault {
  const key = normalizeMasterKey(masterKey);

  return {
    encryptJson<T>(value: T): string {
      const serialized = JSON.stringify(value);
      if (serialized === undefined) {
        throw new Error("Cannot encrypt undefined value");
      }
      const iv = randomBytes(GCM_IV_LENGTH);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const plain = Buffer.from(serialized, "utf8");
      const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
      const tag = cipher.getAuthTag();
      return `v1:${iv.toString("base64url")}:${tag.toString("base64url")}:${encrypted.toString("base64url")}`;
    },

    decryptJson<T>(encoded: string): T {
      const parts = encoded.split(":");
      if (parts.length !== 4 || parts[0] !== "v1") {
        throw new Error("Invalid encrypted secret format");
      }
      const [, ivStr, tagStr, dataStr] = parts;
      if (
        !ivStr ||
        !tagStr ||
        !dataStr ||
        !BASE64URL_RE.test(ivStr) ||
        !BASE64URL_RE.test(tagStr) ||
        !BASE64URL_RE.test(dataStr)
      ) {
        throw new Error("Invalid encrypted secret format");
      }
      const iv = Buffer.from(ivStr, "base64url");
      const tag = Buffer.from(tagStr, "base64url");
      if (iv.length !== GCM_IV_LENGTH) {
        throw new Error("Invalid encrypted secret IV length");
      }
      if (tag.length !== GCM_AUTH_TAG_LENGTH) {
        throw new Error("Invalid encrypted secret auth tag length");
      }
      const data = Buffer.from(dataStr, "base64url");
      const decipher = createDecipheriv("aes-256-gcm", key, iv, {
        authTagLength: GCM_AUTH_TAG_LENGTH,
      });
      decipher.setAuthTag(tag);
      const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
      return JSON.parse(decrypted.toString("utf8")) as T;
    },
  };
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return `scrypt:${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, hexHash] = parts;
  const derived = scryptSync(password, salt, 64);
  const expected = Buffer.from(hexHash, "hex");
  if (derived.length !== expected.length) return false;
  return timingSafeEqual(derived, expected);
}

export function signSessionToken(payload: { userId: string; exp: number }, secret: string): string {
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function verifySessionToken(
  token: string,
  secret: string
): { userId: string; exp: number } | null {
  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expectedSig = createHmac("sha256", secret).update(body).digest("base64url");
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as {
      userId: string;
      exp: number;
    };
    if (!parsed.userId || typeof parsed.exp !== "number" || Date.now() > parsed.exp) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}
