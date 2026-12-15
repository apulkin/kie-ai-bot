const IV_BYTES = 12;

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function importKey(keyB64: string, usages: ("encrypt" | "decrypt")[]): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", fromBase64(keyB64), { name: "AES-GCM" }, false, usages);
}

/** AES-GCM 256. Результат: "<iv base64>.<ciphertext base64>", новый IV на каждый вызов. */
export async function encryptSecret(plain: string, keyB64: string): Promise<string> {
  const key = await importKey(keyB64, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(plain));
  return `${toBase64(iv)}.${toBase64(new Uint8Array(ct))}`;
}

/** Бросает исключение при подмене шифротекста или чужом ключе. */
export async function decryptSecret(enc: string, keyB64: string): Promise<string> {
  const parts = enc.split(".");
  if (parts.length !== 2) throw new Error("bad ciphertext format");
  const [ivB64, ctB64] = parts;
  const key = await importKey(keyB64, ["decrypt"]);
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64(ivB64) }, key, fromBase64(ctB64));
  return new TextDecoder().decode(pt);
}

/** Показываемая часть ключа: только последние 4 символа. */
export function maskKey(key: string): string {
  return "••••" + key.slice(-4);
}

/** URL-safe base64 без паддинга. */
export function randomToken(bytes = 24): string {
  const b64 = toBase64(crypto.getRandomValues(new Uint8Array(bytes)));
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
