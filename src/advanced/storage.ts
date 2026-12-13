import { createHash, createHmac } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { cfg } from "./config.js";

/** Media storage: local disk by default, any S3-compatible bucket (AWS, MinIO, R2, B2, Wasabi) when S3_BUCKET is set. */
export interface Storage { put(key: string, body: Buffer, type: string): Promise<void>; get(key: string): Promise<Buffer | null>; }

const safeKey = (k: string) => k.replace(/[^a-zA-Z0-9/_.-]/g, "_").replace(/\.\.+/g, ".");

export const localStorage = (root = process.env.MEDIA_DIR || join(process.cwd(), "data", "media")): Storage => {
  const path = (k: string) => { const p = resolve(root, safeKey(k)); if (!p.startsWith(resolve(root))) throw new Error("bad key"); return p; };
  return {
    async put(k, body) { const p = path(k); await mkdir(dirname(p), { recursive: true }); await writeFile(p, body); },
    async get(k) { try { return await readFile(path(k)); } catch { return null; } },
  };
};

const sha = (b: string | Buffer) => createHash("sha256").update(b).digest("hex");
const hmac = (k: string | Buffer, s: string) => createHmac("sha256", k).update(s).digest();

/** Minimal AWS Signature V4 client (path-style URLs), so no SDK dependency is needed. */
export const s3Storage = (o = {
  endpoint: process.env.S3_ENDPOINT || `https://s3.${process.env.S3_REGION || "us-east-1"}.amazonaws.com`, region: process.env.S3_REGION || "us-east-1",
  bucket: process.env.S3_BUCKET || "", id: process.env.S3_ACCESS_KEY_ID || "", secret: process.env.S3_SECRET_ACCESS_KEY || "",
}): Storage => {
  const req = async (method: string, key: string, body?: Buffer, type?: string) => {
    const url = new URL(`${o.endpoint.replace(/\/$/, "")}/${o.bucket}/${safeKey(key).split("/").map(encodeURIComponent).join("/")}`);
    const now = new Date().toISOString().replace(/[-:]|\.\d{3}/g, ""), day = now.slice(0, 8);
    const hash = sha(body ?? ""), scope = `${day}/${o.region}/s3/aws4_request`;
    const h: Record<string, string> = { host: url.host, "x-amz-content-sha256": hash, "x-amz-date": now };
    const names = Object.keys(h).sort().join(";");
    const canon = [method, url.pathname, "", Object.keys(h).sort().map((k) => `${k}:${h[k]}\n`).join(""), names, hash].join("\n");
    const key4 = hmac(hmac(hmac(hmac(`AWS4${o.secret}`, day), o.region), "s3"), "aws4_request");
    const sig = createHmac("sha256", key4).update(["AWS4-HMAC-SHA256", now, scope, sha(canon)].join("\n")).digest("hex");
    const { host: _host, ...send } = h;
    return fetch(url, { method, body: body ? new Uint8Array(body) : undefined, headers: { ...send, ...(type ? { "content-type": type } : {}), authorization: `AWS4-HMAC-SHA256 Credential=${o.id}/${scope}, SignedHeaders=${names}, Signature=${sig}` } });
  };
  return {
    async put(k, body, type) { const r = await req("PUT", k, body, type); if (!r.ok) throw new Error(`S3 put ${r.status}`); },
    async get(k) { const r = await req("GET", k); return r.ok ? Buffer.from(await r.arrayBuffer()) : null; },
  };
};

let inst: Storage | null = null;
export const storage = () => (inst ??= cfg.storage === "s3" ? s3Storage() : localStorage());
