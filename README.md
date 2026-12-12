# WhatsApp CRM lite

Standalone, self-hosted WhatsApp CRM built on the official Meta WhatsApp Cloud API. Messages arrive through a signed webhook and become conversations in a shared team inbox.

Runs as a Cloudflare-Workers-style app (D1/SQLite) and can run entirely on your own PC with `wrangler dev`. No Cloudflare account is needed for local use.

## Features

**Phase 1 (done)**
- Inbox of conversations, one per contact. Shows unread counts and a preview of the last message.
- Contact profile with name, company, email, private notes, pipeline stage, assignee and tags.
- Search by name, phone, company, email or username. Filter by stage, tag, assignee (me / unassigned / a person), unread and date.
- Team users with admin and agent roles. Admins add, disable and reset users, manage tags, and block contacts. Every change is recorded in an activity log.
- Reliable intake. The webhook checks Meta's `X-Hub-Signature-256` signature and accepts only allowlisted numbers. Each message is stored exactly once, even under retries or concurrent deliveries. Contacts are keyed by business-scoped user ID, so contacts without a phone number work. Attachments are streamed only to signed-in users.

**Planned:** phase 2 adds replies from the inbox (24-hour window, templates, budget cap) and quick replies. Phase 3 adds CSV import/export and a dashboard. Phase 4 adds connectors (webhook/API, e.g. a jobs website) and broadcasts.

## Run locally

```sh
npm install
cp .dev.vars.example .dev.vars
npx wrangler d1 migrations apply whatsapp-crm-lite --local
node scripts/create-admin.mjs you@example.com a-long-password admin
npx wrangler d1 execute whatsapp-crm-lite --local --command "<printed SQL>"
npx wrangler dev                                    # http://localhost:8787
node scripts/send-test-message.mjs "Hello, I need a quote" AE.1   # fake incoming WhatsApp message
```

Pipeline stages are set by `STAGES` in `wrangler.toml`.

## Connect real WhatsApp (later)

Create a Meta developer app with the WhatsApp product, set `META_APP_SECRET`, `WEBHOOK_VERIFY_TOKEN`, `ALLOWED_PHONE_NUMBER_IDS` (and optionally `WHATSAPP_ACCESS_TOKEN` for media), and point the webhook to `https://<host>/webhook`, subscribed to `messages`. A public HTTPS host is needed for this step.

## Tests

`npm test` covers the crypto unit tests. `npm run e2e` starts the app locally and checks signatures, allowlist, duplicate and concurrent delivery, contacts without a phone number, unread tracking, filters, tags, roles and blocking.
