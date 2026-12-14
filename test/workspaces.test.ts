import { describe, expect, it } from "vitest";
import { SqliteD1 } from "../src/db";
import { persist } from "../src/webhook";
import { numbersApi } from "../src/numbers";
import { als, envProxy, initWorkspaces, workspaceEnv, workspacesApi } from "../src/workspaces";

const inbound = (pnid: string, from: string) => ({ entry: [{ id: "W", changes: [{ field: "messages", value: { metadata: { phone_number_id: pnid },
  contacts: [{ wa_id: from, profile: { name: "X" } }], messages: [{ id: `m-${pnid}-${from}`, from, timestamp: "1700000000", type: "text", text: { body: "hi" } }] } }] }] });
const admin = { id: 1, email: "a@x", role: "admin" } as any;
const call = async (env: any, method: string, path: string, body?: unknown, fn: any = workspacesApi) => {
  const r = await fn(new Request(`http://x/api/${path}`, { method, body: body ? JSON.stringify(body) : undefined }), env, admin, path.split("/"));
  return { body: (await r.json()) as any, cookies: r.headers.getSetCookie() as string[] };
};

describe("multiple workspaces", () => {
  it("creates a separate database per workspace, switches, and routes webhooks by number", async () => {
    const DB = new SqliteD1(":memory:"); DB.migrate("migrations");
    DB.db.exec("INSERT INTO admin_users (email, password_hash, role) VALUES ('a@x', 'h', 'admin')");
    const base = { DB, ALLOWED_PHONE_NUMBER_IDS: "111111", ALLOWED_WABA_IDS: "", GRAPH_API_VERSION: "v21.0" } as any;
    initWorkspaces(base);
    expect((await call(base, "POST", "workspaces", { name: "Dubai Branch" })).body.slug).toBe("dubai-branch");
    const ws = (await workspaceEnv("dubai-branch")) as any;
    expect(ws.DB).not.toBe(DB);
    expect(ws.DB.db.prepare("SELECT role FROM admin_users WHERE email = 'a@x'").get().role).toBe("admin");
    await call(ws, "POST", "numbers", { phone_number_id: "222222", label: "Dubai" }, numbersApi);
    // main's webhook handler persists into main, then offers the payload to every workspace
    for (const p of [inbound("111111", "971500000001"), inbound("222222", "971500000002")]) {
      await persist(base, p); await als.run(ws, () => persist(ws, p));
    }
    expect(DB.db.prepare("SELECT phone_number_id FROM contacts").all().map((r: any) => r.phone_number_id)).toEqual(["111111"]);
    expect(ws.DB.db.prepare("SELECT phone_number_id FROM contacts").all().map((r: any) => r.phone_number_id)).toEqual(["222222"]);
    // the proxy env follows the current workspace
    const proxy = envProxy(base) as any;
    expect(await als.run(ws, () => proxy.DB)).toBe(ws.DB);
    expect(proxy.DB).toBe(DB);
    const sw = await call(base, "POST", "workspaces/dubai-branch/switch");
    expect(sw.body.ok).toBe(true);
    expect(sw.cookies.some((c) => c.startsWith("wcl_ws=dubai-branch"))).toBe(true);
    expect(ws.DB.db.prepare("SELECT COUNT(*) AS n FROM admin_sessions").get().n).toBe(1);
    const list = (await call(base, "GET", "workspaces")).body;
    expect(list.items.map((w: any) => w.slug)).toEqual(["", "dubai-branch"]);
    await call(base, "DELETE", "workspaces/dubai-branch");
    expect(await workspaceEnv("dubai-branch")).toBeNull();
  });
});
