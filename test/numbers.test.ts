import { describe, expect, it } from "vitest";
import { SqliteD1 } from "../src/db";
import { persist } from "../src/webhook";
import { numbersApi, numbers, tokenFor } from "../src/numbers";

const mkEnv = () => {
  const DB = new SqliteD1(":memory:"); DB.migrate("migrations");
  return { DB, ALLOWED_PHONE_NUMBER_IDS: "111111", NUMBER_LABELS: "111111:Main", ALLOWED_WABA_IDS: "", WHATSAPP_ACCESS_TOKEN: "default", GRAPH_API_VERSION: "v21.0" } as any;
};
const admin = { id: 1, email: "a@x", role: "admin" } as any;
const call = async (env: any, method: string, path: string, body?: unknown, user = admin) =>
  (await (await numbersApi(new Request(`http://x/api/${path}`, { method, body: body ? JSON.stringify(body) : undefined }), env, user, path.split("/")))!.json()) as any;
const inbound = (pnid: string, from: string) => ({ entry: [{ id: "W", changes: [{ field: "messages", value: { metadata: { phone_number_id: pnid },
  contacts: [{ wa_id: from, profile: { name: "X" } }], messages: [{ id: `m-${pnid}-${from}`, from, timestamp: "1700000000", type: "text", text: { body: "hi" } }] } }] }] });

describe("multiple WhatsApp numbers", () => {
  it("adds a number in the app, receives on it, uses its own token, and turns it off", async () => {
    const env = mkEnv();
    expect((await call(env, "POST", "numbers", { phone_number_id: "222222", label: "Sales", access_token: "tok2" })).ok).toBe(true);
    expect((await numbers(env)).map((n) => n.label)).toEqual(["Main", "Sales"]);
    expect(await persist(env, inbound("222222", "971500000001"))).toBe(1);
    expect(await persist(env, inbound("333333", "971500000002"))).toBe(0); // unknown number ignored
    expect(await tokenFor(env, "222222")).toBe("tok2");
    expect(await tokenFor(env, "111111")).toBe("default");
    const list = await call(env, "GET", "numbers");
    expect(list.find((n: any) => n.id === "222222")).toMatchObject({ contacts: 1, has_token: true, source: "app" });
    expect(JSON.stringify(list)).not.toContain("tok2");
    expect((await call(env, "DELETE", "numbers/222222")).deactivated).toBe(true);
    expect(await persist(env, inbound("222222", "971500000003"))).toBe(0);
    expect((await call(env, "POST", "numbers", { phone_number_id: "444444" }, { ...admin, role: "agent" })).error).toBe("admin only");
  });
});
