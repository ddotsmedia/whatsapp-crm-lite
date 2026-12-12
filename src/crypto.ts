const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const unhex = (h: string) => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));

/** Verifies Meta's X-Hub-Signature-256 over the raw request bytes (constant-time via WebCrypto). */
export async function verifyMetaSignature(raw: ArrayBuffer, header: string | null, secret: string): Promise<boolean> {
  const m = /^sha256=([a-f0-9]{64})$/i.exec(header ?? "");
  if (!m || !secret) return false;
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  return crypto.subtle.verify("HMAC", key, unhex(m[1]), raw);
}

export async function signMeta(raw: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return "sha256=" + hex(await crypto.subtle.sign("HMAC", key, enc.encode(raw)));
}

export const sha256 = async (s: string) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
export const randomToken = () => hex(crypto.getRandomValues(new Uint8Array(32)).buffer);

const ITER = 100_000; // Workers caps PBKDF2 at 100k iterations
/** Format: pbkdf2$<iter>$<salt hex>$<hash hex> */
export async function hashPassword(pw: string, saltHex = randomToken().slice(0, 32), iter = ITER): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(pw), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: unhex(saltHex), iterations: iter }, key, 256);
  return `pbkdf2$${iter}$${saltHex}$${hex(bits)}`;
}

export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [alg, iter, salt, want] = stored.split("$");
  if (alg !== "pbkdf2" || !want) return false;
  const got = (await hashPassword(pw, salt, Number(iter))).split("$")[3];
  let diff = got.length ^ want.length;
  for (let i = 0; i < Math.min(got.length, want.length); i++) diff |= got.charCodeAt(i) ^ want.charCodeAt(i);
  return diff === 0;
}
