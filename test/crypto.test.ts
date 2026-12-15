import { expect, it } from "vitest";
import { encryptSecret, decryptSecret, maskKey, randomToken } from "../src/crypto.ts";
import { TEST_KEY } from "./fixtures.ts";

const K = TEST_KEY;
it("шифрует и расшифровывает", async () => {
  const enc = await encryptSecret("kie-secret-key-123", K);
  expect(enc).not.toContain("kie-secret");
  expect(await decryptSecret(enc, K)).toBe("kie-secret-key-123");
});
it("каждый раз новый IV", async () => {
  expect(await encryptSecret("a", K)).not.toBe(await encryptSecret("a", K));
});
it("чужой мастер-ключ не расшифровывает", async () => {
  const other = btoa(String.fromCharCode(...new Uint8Array(32).fill(9)));
  await expect(decryptSecret(await encryptSecret("a", K), other)).rejects.toThrow();
});
it("maskKey", () => expect(maskKey("abcdef123456")).toBe("••••3456"));
it("randomToken уникален и url-safe", () => {
  const t = randomToken(); expect(t).toMatch(/^[A-Za-z0-9_-]+$/); expect(t).not.toBe(randomToken());
});
