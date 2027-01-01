/** Slows down password guessing: after MAX wrong tries for one account from one address, that pair waits out the window. */
const MAX = 10, WINDOW_MS = 15 * 60_000;
const fails = new Map<string, { n: number; until: number }>();
export const guessKey = (req: Request, account: string) => `${account}|${req.headers.get("x-client-ip") ?? ""}`;
export function tooMany(key: string) { const f = fails.get(key); return !!f && f.until > Date.now() && f.n >= MAX; }
export function failed(key: string) {
  const now = Date.now(), f = fails.get(key);
  if (fails.size > 10_000) for (const [k, v] of fails) if (v.until <= now) fails.delete(k);
  if (f && f.until > now) f.n++; else fails.set(key, { n: 1, until: now + WINDOW_MS });
}
export const passed = (key: string) => void fails.delete(key);
