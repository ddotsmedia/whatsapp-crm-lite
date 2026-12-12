# Website import endpoint (publishing target contract)

Each website that receives jobs implements one endpoint. ddotsjobs.com is the first target.

```
POST /api/internal/job-import
Authorization: Bearer <shared secret, stored as a Worker secret>
Idempotency-Key: whatsapp-crm-lite-<submission id>
Content-Type: application/json

{
  "source": "whatsapp",
  "source_submission_id": "8271",
  "title": "Accountant", "company": "Example Trading LLC", "description": "...",
  "location": "Dubai", "category": null, "job_type": null, "experience": "3 years",
  "salary_min": 4000, "salary_max": 5000, "currency": "AED",
  "application_email": "hr@example.com", "application_phone": null, "application_url": null,
  "closing_date": "31 Dec 2026",
  "approved_by": "admin@example.com", "approved_at": "2026-12-12 10:00:00"
}
```

Response on success (2xx): `{ "job_id": "123", "url": "https://site/jobs/123" }`. On error: non-2xx with `{ "error": "message" }`.

The website must:

1. Compare the bearer token in constant time; reject anything else with 401.
2. Store `(source, source_submission_id)` with a unique constraint. If it already exists, return the existing `job_id` and `url` with 200, so retries never create a second job.
3. Create the job through its normal job-creation code (validation, categories, expiry, search indexing), not by writing straight to tables.
4. Treat all fields as untrusted text: validate lengths and formats, escape on display.

Private sender details (WhatsApp number, BSUID, original message) are never sent.
