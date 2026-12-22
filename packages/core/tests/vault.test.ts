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

  it("rejects decryption under wrong key or tampered payload", () => {
    const vault1 = createCryptoVault(KEY_HEX);
    const vault2 = createCryptoVault(OTHER_KEY);
    const enc = vault1.encryptJson({ token: "meta-123" });

    expect(() => vault2.decryptJson(enc)).toThrow();
    const parts = enc.split(":");
    parts[3] = parts[3].slice(0, -2) + (parts[3].endsWith("aa") ? "bb" : "aa");
    expect(() => vault1.decryptJson(parts.join(":"))).toThrow();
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
