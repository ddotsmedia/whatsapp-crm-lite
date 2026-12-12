import { describe, expect, it } from "vitest";
import { hashPassword, signMeta, verifyMetaSignature, verifyPassword } from "../src/crypto";

describe("crypto", () => {
  it("verifies Meta signatures and rejects tampering", async () => {
    const raw = '{"a":1}';
    const sig = await signMeta(raw, "secret");
    const buf = new TextEncoder().encode(raw).buffer;
    expect(await verifyMetaSignature(buf, sig, "secret")).toBe(true);
    expect(await verifyMetaSignature(buf, sig, "other")).toBe(false);
    expect(await verifyMetaSignature(new TextEncoder().encode('{"a":2}').buffer, sig, "secret")).toBe(false);
    expect(await verifyMetaSignature(buf, null, "secret")).toBe(false);
  });
  it("hashes and verifies passwords", async () => {
    const h = await hashPassword("correct horse battery");
    expect(await verifyPassword("correct horse battery", h)).toBe(true);
    expect(await verifyPassword("wrong", h)).toBe(false);
  });
});
