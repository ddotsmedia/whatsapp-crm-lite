import type { Request as ExReq, Response as ExRes } from "express";

/** Converts an Express request into a standard Web Request (raw body preserved for signature checks). */
export async function toWebRequest(req: ExReq): Promise<Request> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) { size += c.length; if (size > 25_000_000) throw new Error("Body too large"); chunks.push(c as Buffer); }
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (v != null) headers.set(k, Array.isArray(v) ? v.join(", ") : String(v));
  const url = `${req.protocol}://${req.get("host") ?? "localhost"}${req.originalUrl}`;
  const hasBody = !["GET", "HEAD"].includes(req.method) && chunks.length;
  return new Request(url, { method: req.method, headers, body: hasBody ? Buffer.concat(chunks) : undefined });
}

/** Writes a Web Response back through Express. */
export async function sendWebResponse(res: ExRes, r: Response) {
  res.status(r.status);
  const cookies = r.headers.getSetCookie();
  r.headers.forEach((v, k) => { if (k !== "set-cookie") res.setHeader(k, v); });
  if (cookies.length) res.setHeader("set-cookie", cookies);
  res.end(Buffer.from(await r.arrayBuffer()));
}
