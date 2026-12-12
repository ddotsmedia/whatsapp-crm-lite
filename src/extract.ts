/** Rule-based job field extraction. Leaves uncertain fields empty; never invents data. */
export interface Draft {
  title?: string; company_name?: string; location?: string; description?: string;
  salary_min?: number; salary_max?: number; salary_currency?: string; experience?: string;
  public_contact_email?: string; public_contact_phone?: string; application_url?: string; closing_date?: string;
  missing_fields: string[]; flags: string[];
}

const LABELS: [keyof Draft, RegExp][] = [
  ["title", /^(?:job\s*title|position|role|vacancy)\s*[:\-]\s*(.+)$/im],
  ["company_name", /^(?:company|employer|organi[sz]ation)\s*[:\-]\s*(.+)$/im],
  ["location", /^(?:location|city|place)\s*[:\-]\s*(.+)$/im],
  ["experience", /^(?:experience(?:\s*(?:and|&)\s*requirements)?|requirements)\s*[:\-]\s*(.+)$/im],
  ["closing_date", /^(?:closing\s*date|deadline|apply\s*by|last\s*date)\s*[:\-]\s*(.+)$/im],
];
const CITIES = ["Dubai", "Abu Dhabi", "Sharjah", "Ajman", "Ras Al Khaimah", "Fujairah", "Umm Al Quwain", "Al Ain"];
const REQUIRED: (keyof Draft)[] = ["title", "company_name", "location"];
const SHORTENERS = /\b(bit\.ly|tinyurl\.com|t\.co|goo\.gl|cutt\.ly|rb\.gy|is\.gd)\b/i;

export function extractJob(text: string | null | undefined): Draft {
  const t = (text ?? "").slice(0, 8000);
  const d: Draft = { missing_fields: [], flags: [] };
  if (t.trim()) d.description = t.trim();

  for (const [k, re] of LABELS) {
    const v = re.exec(t)?.[1]?.trim();
    if (v && !/^(n\/?a|-|none)$/i.test(v)) (d as any)[k] = v.slice(0, 200);
  }
  if (!d.title) {
    const m = /^\s*([A-Za-z][A-Za-z /&.-]{2,60}?)\s+(?:required|wanted|needed|vacancy|hiring)\b/im.exec(t)
      ?? /\b(?:hiring|looking for|we need)\s+(?:an?\s+)?([A-Za-z][A-Za-z /&.-]{2,60}?)(?=[,.\n]|$)/i.exec(t);
    if (m) d.title = m[1].trim();
  }
  if (!d.location) d.location = CITIES.find((c) => new RegExp(`\\b${c}\\b`, "i").test(t));

  const email = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.exec(t)?.[0];
  if (email) d.public_contact_email = email.toLowerCase();
  const phone = /(?:\+?971|00971|\b0)[\s-]?(?:5\d|[2-9])[\s-]?\d{3}[\s-]?\d{4}\b/.exec(t)?.[0];
  if (phone) d.public_contact_phone = phone.replace(/[\s-]/g, "");
  const url = /\bhttps?:\/\/[^\s<>"']+/i.exec(t)?.[0];
  if (url) {
    d.application_url = url.replace(/[).,]+$/, "");
    if (SHORTENERS.test(url) || /^http:/i.test(url)) d.flags.push("suspicious_link");
  }

  const sal = /(AED|DHS?|USD|\$)?\s*([\d,]{3,7})\s*(?:-|–|to)\s*(?:AED|DHS?|USD|\$)?\s*([\d,]{3,7})\s*(AED|DHS?|USD)?/i.exec(t)
    ?? /(AED|DHS?|USD|\$)\s*([\d,]{3,7})()()/i.exec(t);
  if (sal && (sal[1] || sal[4] || /salary/i.test(t))) {
    const n = (s: string) => Number(s.replace(/,/g, ""));
    d.salary_min = n(sal[2]);
    if (sal[3]) d.salary_max = n(sal[3]);
    const cur = (sal[1] || sal[4] || "AED").toUpperCase();
    d.salary_currency = cur === "$" ? "USD" : cur.startsWith("DH") ? "AED" : cur;
  }
  if (!d.experience) {
    const e = /\b(\d{1,2}\+?|one|two|three|four|five)\s*(?:-\s*\d+\s*)?(?:years?|yrs?)(?:'|’)?\s*(?:of\s*)?experience\b/i.exec(t);
    if (e) d.experience = e[0];
  }

  if (!d.public_contact_email && !d.public_contact_phone && !d.application_url) d.missing_fields.push("application_contact");
  for (const k of REQUIRED) if (!d[k]) d.missing_fields.push(k);
  if (/\b(cv|resume|curriculum vitae)\b/i.test(t) && !/\b(send|share|submit|email)\b.*\b(cv|resume)\b/i.test(t)) d.flags.push("possible_candidate_cv");
  if (/\b(fee|deposit|registration charge|visa (?:cost|charge))\b/i.test(t)) d.flags.push("mentions_fee");
  return d;
}
