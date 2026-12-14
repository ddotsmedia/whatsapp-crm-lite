import { describe, expect, it } from "vitest";
import { SqliteD1 } from "../src/db";
import { persist } from "../src/webhook";
import { qualifyApi } from "../src/qualify";

const mkEnv = () => { const DB = new SqliteD1(":memory:"); DB.migrate("migrations"); return { DB, ALLOWED_PHONE_NUMBER_IDS: "P1", ALLOWED_WABA_IDS: "", GRAPH_API_VERSION: "v21.0" } as any; };
const admin = { id: 1, email: "a@x", role: "admin" } as any;
const call = async (env: any, method: string, path: string, body?: unknown) =>
  (await (await qualifyApi(new Request(`http://x/api/${path}`, { method, body: body ? JSON.stringify(body) : undefined }), env, admin, path.split("/")))!.json()) as any;
let n = 0;
const msg = (env: any, text: string) => persist(env, { entry: [{ id: "W", changes: [{ field: "messages", value: { metadata: { phone_number_id: "P1" },
  contacts: [{ wa_id: "971500000001", profile: { name: "Lee" } }], messages: [{ id: `m${++n}`, from: "971500000001", timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: text } }] } }] }] });

describe("lead qualification", () => {
  it("asks new contacts the questions, saves answers, scores and promotes hot leads", async () => {
    const env = mkEnv();
    await call(env, "PUT", "qualify/settings", { enabled: "1", hot: 50, warm: 20 });
    await call(env, "POST", "qualify/questions", { question: "Your email?", field: "email", sort: 1 });
    await call(env, "POST", "qualify/questions", { question: "Budget?", field: "budget", choices: "Under 1k|1k-10k|Over 10k", sort: 2 });
    await call(env, "POST", "qualify/rules", { kind: "field", match: "email", points: 20 });
    await call(env, "POST", "qualify/rules", { kind: "answer", match: "budget=over 10k", points: 40 });
    await call(env, "POST", "qualify/rules", { kind: "keyword", match: "price", points: 5 });
    await msg(env, "hi, what's the price?");
    const out = () => env.DB.db.prepare("SELECT body FROM messages WHERE direction = 'out' ORDER BY id").all().map((r: any) => r.body);
    expect(out()).toEqual(["Your email?"]);
    await msg(env, "lee@example.com");
    expect(out()[1]).toContain("3. Over 10k");
    await msg(env, "3");
    const c = env.DB.db.prepare("SELECT * FROM contacts").get();
    expect(c).toMatchObject({ email: "lee@example.com", lead_score: 65, lead_grade: "hot", stage: "qualified" });
    expect(JSON.parse(c.custom_json).budget).toBe("Over 10k");
    expect(out()).toHaveLength(3); // outro
    const leads = await call(env, "GET", "qualify/leads");
    expect(leads[0]).toMatchObject({ lead_grade: "hot", q_done: 1 });
  });
});
