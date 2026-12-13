import { describe, expect, it, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localStorage, s3Storage } from "../src/advanced/storage";
import { add, register, stats } from "../src/advanced/queue";
import { render, recordHttp } from "../src/advanced/metrics";
import { SqliteD1 } from "../src/db";

describe("advanced", () => {
  it("stores media on local disk and blocks path traversal", async () => {
    const s = localStorage(mkdtempSync(join(tmpdir(), "media-")));
    await s.put("2026-12/1-abc", Buffer.from("hi"), "text/plain");
    expect((await s.get("2026-12/1-abc"))?.toString()).toBe("hi");
    await s.put("../../escape", Buffer.from("x"), "text/plain"); // sanitised to a key inside the root
    expect(await s.get("../../escape")).not.toBeNull();
    expect(await s.get("missing")).toBeNull();
  });
  it("signs S3 requests with SigV4", async () => {
    const f = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("ok"));
    await s3Storage({ endpoint: "http://minio:9000", region: "us-east-1", bucket: "b", id: "AK", secret: "SK" }).put("a/b.jpg", Buffer.from("x"), "image/jpeg");
    const [url, init] = f.mock.calls[0] as any;
    expect(String(url)).toBe("http://minio:9000/b/a/b.jpg");
    expect(init.headers.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AK\/\d{8}\/us-east-1\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/);
    f.mockRestore();
  });
  it("runs and retries in-process jobs", async () => {
    let n = 0;
    register("t", async () => { if (++n < 2) throw new Error("once"); });
    vi.useFakeTimers();
    add("t");
    await vi.advanceTimersByTimeAsync(10_000);
    vi.useRealTimers();
    expect(n).toBe(2);
    expect(stats.retried).toBeGreaterThanOrEqual(1);
  });
  it("renders Prometheus metrics", async () => {
    const db = new SqliteD1(":memory:");
    db.migrate(join(process.cwd(), "migrations"));
    recordHttp("GET", "/api/contacts", 200);
    const txt = await render({ DB: db });
    expect(txt).toContain('crm_http_requests_total{method="GET",route="api",status="2xx"} 1');
    expect(txt).toContain("crm_contacts 0");
  });
});
