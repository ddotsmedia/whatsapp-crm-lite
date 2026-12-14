import { describe, expect, it } from "vitest";
import { SqliteD1 } from "../src/db";
import { analyticsApi } from "../src/analytics";

describe("advanced reporting", () => {
  it("compares periods, measures first response, filters by number and exports CSV", async () => {
    const DB = new SqliteD1(":memory:"); DB.migrate("migrations");
    const env = { DB } as any, d = DB.db;
    d.exec(`INSERT INTO admin_users (email, password_hash, role) VALUES ('a@x', 'x', 'admin');
      INSERT INTO contacts (phone_number_id, wa_user_id, phone, created_at) VALUES ('P1', '1', '1', datetime('now', '-1 day')), ('P2', '2', '2', datetime('now', '-1 day')), ('P1', '3', '3', datetime('now', '-40 days'));
      INSERT INTO messages (contact_id, phone_number_id, wa_message_id, direction, type, body, status, created_at) VALUES
        (1, 'P1', 'a', 'in', 'text', 'hi', 'received', datetime('now', '-1 day')), (2, 'P2', 'b', 'in', 'text', 'hi', 'received', datetime('now', '-1 day')),
        (3, 'P1', 'c', 'in', 'text', 'hi', 'received', datetime('now', '-40 days'));
      INSERT INTO messages (contact_id, phone_number_id, wa_message_id, direction, type, body, status, sent_by, created_at) VALUES (1, 'P1', 'd', 'out', 'text', 'yo', 'sent', 1, datetime('now', '-1 day', '+10 minutes'));`);
    const get = async (q: string, csv = false) => {
      const r = await analyticsApi(new Request(`http://x/api/analytics${csv ? "/csv" : ""}?${q}`), env, {} as any, csv ? ["analytics", "csv"] : ["analytics"]);
      return csv ? r!.text() : r!.json();
    };
    const r: any = await get("");
    expect(r.range.days).toBe(30);
    expect(r.current).toMatchObject({ new_contacts: 2, received: 2, sent: 1, conversations: 2, unanswered: 1, first_response_mins: 10 });
    expect(r.previous).toMatchObject({ new_contacts: 1, received: 1 });
    expect(r.change.new_contacts).toBe(100);
    expect(r.series).toHaveLength(30);
    expect(r.breakdowns.agent[0]).toMatchObject({ key: "a@x", replies: 1 });
    expect(((await get("number=P2")) as any).current.received).toBe(1);
    const csv = (await get("", true)) as string;
    expect(csv).toContain("new_contacts,2,1,100");
    expect(csv).toContain("By number");
  });
});
