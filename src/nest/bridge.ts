import { PayloadTooLargeException } from "@nestjs/common";
import type { Request as ExReq, Response as ExRes } from "express";

/** Body limit for anything that isn't a signed-in staff request (those may upload media). */
export const PUBLIC_BODY = 2_000_000;
export const STAFF_BODY = 25_000_000;

function headersOf(req: ExReq) {
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (v != null) headers.set(k, Array.isArray(v) ? v.join(", ") : String(v));
  headers.set("x-client-ip", req.ip ?? ""); // always ours, never the visitor's own header
  return headers;
}
/** Headers only, for checking the session before the body is read. */
export const headRequest = (req: ExReq) => new Request("http://local/", { headers: headersOf(req) });

/** Converts an Express request into a standard Web Request (raw body preserved for signature checks). */
export async function toWebRequest(req: ExReq, max = PUBLIC_BODY): Promise<Request> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) { size += c.length; if (size > max) throw new PayloadTooLargeException(); chunks.push(c as Buffer); }
  const headers = headersOf(req);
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
