import { describe, expect, it } from "vitest";
import { extractJob } from "../src/extract";
import { hashPassword, signMeta, verifyMetaSignature, verifyPassword } from "../src/crypto";

describe("extractJob", () => {
  it("parses the free-text example from the research doc", () => {
    const d = extractJob("Accountant required, ABC Trading, Dubai, AED 4,000–5,000, three years' experience, hr@example.com");
    expect(d).toMatchObject({ title: "Accountant", location: "Dubai", salary_min: 4000, salary_max: 5000, salary_currency: "AED", public_contact_email: "hr@example.com" });
    expect(d.experience).toMatch(/three years/);
    expect(d.missing_fields).toEqual(["company_name"]);
  });
  it("parses the labelled template", () => {
    const d = extractJob("Job title: Sales Executive\nCompany: Example LLC\nLocation: Abu Dhabi\nSalary, if disclosed: N/A\nApplication email, phone or link: +971 50 123 4567\nClosing date: 31 Dec 2026");
    expect(d).toMatchObject({ title: "Sales Executive", company_name: "Example LLC", location: "Abu Dhabi", public_contact_phone: "+971501234567", closing_date: "31 Dec 2026" });
    expect(d.salary_min).toBeUndefined();
    expect(d.missing_fields).toEqual([]);
  });
  it("keeps unstructured text and flags risks without inventing fields", () => {
    const d = extractJob("Hello, pay registration fee then apply at http://bit.ly/x");
    expect(d.title).toBeUndefined();
    expect(d.flags).toEqual(expect.arrayContaining(["suspicious_link", "mentions_fee"]));
    expect(d.description).toContain("Hello");
  });
});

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
