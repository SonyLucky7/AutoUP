import { describe, expect, it } from "vitest";
import {
  createCryptoVault,
  hashPassword,
  verifyPassword,
  signSessionToken,
  verifySessionToken,
} from "../src/crypto/vault.js";

const KEY_HEX = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const OTHER_KEY = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";

describe("CryptoVault", () => {
  it("encrypts and decrypts structured secrets round-trip with distinct IVs", () => {
    const vault = createCryptoVault(KEY_HEX);
    const payload = { accessToken: "secret-abc", refreshToken: "refresh-xyz" };

    const c1 = vault.encryptJson(payload);
    const c2 = vault.encryptJson(payload);

    expect(c1).not.toBe(c2);
    expect(c1.startsWith("v1:")).toBe(true);
    expect(vault.decryptJson<typeof payload>(c1)).toEqual(payload);
  });

  it("encrypts and decrypts structured secrets round-trip with a valid 32-byte base64 master key", () => {
    const keyBase64 = Buffer.from(KEY_HEX, "hex").toString("base64");
    const vault = createCryptoVault(keyBase64);
    const payload = { accessToken: "b64-secret", count: 42 };

    const enc = vault.encryptJson(payload);
    expect(vault.decryptJson<typeof payload>(enc)).toEqual(payload);
  });

  it("rejects master keys with invalid base64 characters, padding, or length", () => {
    const validBase64 = Buffer.from(KEY_HEX, "hex").toString("base64");
    expect(() => createCryptoVault(`${validBase64}!`)).toThrow(/AUTOUP_MASTER_KEY/);
    expect(() => createCryptoVault(`${validBase64.slice(0, 10)}$${validBase64.slice(10)}`)).toThrow(
      /AUTOUP_MASTER_KEY/
    );
    expect(() => createCryptoVault(`${validBase64.slice(0, 20)} ${validBase64.slice(20)}`)).toThrow(
      /AUTOUP_MASTER_KEY/
    );
    expect(() => createCryptoVault(Buffer.alloc(16, 1).toString("base64"))).toThrow(
      /AUTOUP_MASTER_KEY/
    );
    expect(() => createCryptoVault("")).toThrow(/AUTOUP_MASTER_KEY/);
    expect(() => createCryptoVault("not-valid-key!!!")).toThrow(/AUTOUP_MASTER_KEY/);
  });

  it("throws an explicit error when encrypting undefined", () => {
    const vault = createCryptoVault(KEY_HEX);
    expect(() => vault.encryptJson(undefined)).toThrow("Cannot encrypt undefined value");
  });

  it("rejects decryption under wrong key, tampered ciphertext, or tampered auth tag", () => {
    const vault1 = createCryptoVault(KEY_HEX);
    const vault2 = createCryptoVault(OTHER_KEY);
    const enc = vault1.encryptJson({ token: "meta-123" });

    expect(() => vault2.decryptJson(enc)).toThrow();
    const parts = enc.split(":");
    parts[3] = parts[3].slice(0, -2) + (parts[3].endsWith("aa") ? "bb" : "aa");
    expect(() => vault1.decryptJson(parts.join(":"))).toThrow();

    const tagParts = enc.split(":");
    tagParts[2] = tagParts[2].slice(0, -2) + (tagParts[2].endsWith("aa") ? "bb" : "aa");
    expect(() => vault1.decryptJson(tagParts.join(":"))).toThrow();
  });

  it("rejects truncated or wrong-length GCM auth tags, wrong IV lengths, and malformed v1 envelopes", () => {
    const vault = createCryptoVault(KEY_HEX);
    const enc = vault.encryptJson({ token: "gcm-bounds" });
    const [, ivStr, tagStr, dataStr] = enc.split(":");

    // Truncated auth tag (< 16 bytes) and oversized auth tag (> 16 bytes)
    const shortTag = Buffer.from(tagStr, "base64url").subarray(0, 12).toString("base64url");
    expect(() => vault.decryptJson(`v1:${ivStr}:${shortTag}:${dataStr}`)).toThrow(/tag/i);
    const longTag = Buffer.alloc(17, 1).toString("base64url");
    expect(() => vault.decryptJson(`v1:${ivStr}:${longTag}:${dataStr}`)).toThrow(/tag/i);

    // Wrong IV lengths (!= 12 bytes)
    const shortIv = Buffer.alloc(8, 1).toString("base64url");
    expect(() => vault.decryptJson(`v1:${shortIv}:${tagStr}:${dataStr}`)).toThrow(/iv/i);
    const longIv = Buffer.alloc(16, 1).toString("base64url");
    expect(() => vault.decryptJson(`v1:${longIv}:${tagStr}:${dataStr}`)).toThrow(/iv/i);

    // Malformed envelopes
    expect(() => vault.decryptJson("")).toThrow(/Invalid encrypted secret format/);
    expect(() => vault.decryptJson(`v2:${ivStr}:${tagStr}:${dataStr}`)).toThrow(
      /Invalid encrypted secret format/
    );
    expect(() => vault.decryptJson(`v1:${ivStr}:${tagStr}`)).toThrow(
      /Invalid encrypted secret format/
    );
    expect(() => vault.decryptJson(`v1:${ivStr}:${tagStr}:${dataStr}:extra`)).toThrow(
      /Invalid encrypted secret format/
    );
    expect(() => vault.decryptJson(`v1:${ivStr}!:${tagStr}:${dataStr}`)).toThrow(
      /Invalid encrypted secret format/
    );
    expect(() => vault.decryptJson(`v1:${ivStr}:${tagStr}:`)).toThrow(
      /Invalid encrypted secret format/
    );
  });

  it("hashes and verifies passwords with scrypt", () => {
    const digest = hashPassword("correct horse battery staple");
    expect(verifyPassword("correct horse battery staple", digest)).toBe(true);
    expect(verifyPassword("wrong password", digest)).toBe(false);
  });

  it("signs and verifies HMAC session tokens with expiry", () => {
    const tok = signSessionToken({ userId: "usr_1", exp: Date.now() + 60_000 }, "secret-123");
    expect(verifySessionToken(tok, "secret-123")?.userId).toBe("usr_1");
    expect(verifySessionToken(tok, "wrong")).toBeNull();

    const expired = signSessionToken({ userId: "usr_1", exp: Date.now() - 1000 }, "secret-123");
    expect(verifySessionToken(expired, "secret-123")).toBeNull();
  });
});
