import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

/** Outgoing requests to addresses that people type in (connectors, workflows, page import, push) may only reach public hosts. */
const internal = new BlockList();
for (const [a, n] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3]] as const) internal.addSubnet(a, n, "ipv4");
for (const [a, n] of [["::", 127], ["64:ff9b::", 96], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]] as const) internal.addSubnet(a, n, "ipv6");

export function isInternalIp(ip: string): boolean {
  const mapped = /^::ffff:(?:(\d+\.\d+\.\d+\.\d+)|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/i.exec(ip);
  if (mapped) {
    const [hi, lo] = [parseInt(mapped[2] ?? "0", 16), parseInt(mapped[3] ?? "0", 16)];
    return internal.check(mapped[1] ?? `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`, "ipv4");
  }
  return internal.check(ip, isIP(ip) === 6 ? "ipv6" : "ipv4");
}

/** Throws when the address is not http(s) or points inside the server's own network. */
export async function assertPublicUrl(raw: string | URL, allowLocalhost = false): Promise<void> {
  const u = new URL(raw);
  if (!["http:", "https:"].includes(u.protocol)) throw new Error("URL must be http or https");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (allowLocalhost && ["localhost", "127.0.0.1"].includes(host)) return;
  // A name that doesn't resolve is left for fetch to report.
  const ips = isIP(host) ? [host] : (await lookup(host, { all: true }).catch(() => [])).map((x) => x.address);
  if (ips.some(isInternalIp)) throw new Error("URL points to a private network address");
}

/** fetch() for typed-in addresses: every hop, redirects included, must be public. */
export async function safeFetch(raw: string, init: RequestInit = {}, allowLocalhost = false): Promise<Response> {
  let url = raw;
  for (let hop = 0; hop < 4; hop++) {
    await assertPublicUrl(url, allowLocalhost && hop === 0);
    const r = await fetch(url, { ...init, redirect: "manual" }), to = r.headers?.get("location");
    if (![301, 302, 303, 307, 308].includes(r.status) || !to) return r;
    url = new URL(to, url).toString();
    if (r.status < 307 && init.method !== "GET") init = { ...init, method: "GET", body: undefined };
  }
  throw new Error("Too many redirects");
}
