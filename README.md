# WhatsApp CRM lite

Standalone WhatsApp job intake for DdotsMediaJobs. Employers send vacancies to a WhatsApp number, they land in a private review queue, and an admin approves them before they are published to a job website (ddotsjobs.com first; other sites can be added as publishing targets).

Stack: Cloudflare Worker + D1 + static admin page. Official Meta WhatsApp Cloud API. No outgoing WhatsApp messages and no AI in v1, so messaging cost is AED 0.

## How it works

1. `POST /webhook` verifies Meta's `X-Hub-Signature-256` on the raw body, checks the phone number ID (and optional WABA ID) allowlist, and stores each message once (`UNIQUE(phone_number_id, wa_message_id)`) together with a pending submission in one D1 transaction. Storage failure returns 503 so Meta retries. Status-only events, group messages and unknown numbers never create submissions.
2. Senders are keyed by business-scoped user ID (`from_user_id`) with phone number optional, so username users work.
3. Simple rules pre-fill title, company, location, salary, experience, contact and closing date, and flag missing fields, suspicious links and fee mentions. Uncertain fields stay empty. The original message is always kept.
4. Admins review at `/`: original message beside editable fields, approve / needs details / duplicate / reject (reason required) / split one message into several vacancies, block or verify senders. Every action is audited.
5. Approve publishes through the target's import endpoint with a stable `Idempotency-Key`. A guarded status transition means double clicks or retries create one job. Failures show as `publish_failed` with a retry button.
6. Attachments are streamed from Meta's media API to signed-in admins only (needs `WHATSAPP_ACCESS_TOKEN`); nothing is stored or made public.

## Run locally (no Cloudflare account needed)

```sh
npm install
cp .dev.vars.example .dev.vars
npx wrangler d1 migrations apply whatsapp-crm-lite --local
node scripts/create-admin.mjs you@example.com 'a-long-password' admin   # run the printed SQL with:
npx wrangler d1 execute whatsapp-crm-lite --local --command "<printed SQL>"
npx wrangler dev        # http://localhost:8787 (runs entirely on your PC)
node scripts/send-test-message.mjs "Accountant required, ABC Trading, Dubai, AED 4000-5000, hr@abc.example"
```

## Setup (production)

```sh
npm install
npx wrangler d1 create whatsapp-crm-lite          # put the database_id into wrangler.toml
npm run db:migrate
npx wrangler secret put META_APP_SECRET            # Meta app > Settings > Basic > App secret
npx wrangler secret put WEBHOOK_VERIFY_TOKEN       # any long random string
npx wrangler secret put WHATSAPP_ACCESS_TOKEN      # optional, for attachment preview (system user token)
npx wrangler secret put DDOTSJOBS_IMPORT_TOKEN     # shared with ddotsjobs.com's import endpoint
# set ALLOWED_PHONE_NUMBER_IDS (and optionally ALLOWED_WABA_IDS) in wrangler.toml [vars]
npm run deploy
node scripts/create-admin.mjs you@example.com 'a-long-password' admin
npx wrangler d1 execute whatsapp-crm-lite --remote --command "<printed SQL>"
```

Then in the Meta app: WhatsApp > Configuration > Webhook URL `https://<worker>/webhook`, verify token = `WEBHOOK_VERIFY_TOKEN`, subscribe to `messages`. Start with Meta's test number; use a dedicated intake number for production. Do not migrate your existing WhatsApp Business App number just to test this.

## Built-in job board

The default publishing target is `internal`: approved jobs appear on `/jobs.html` and in the public `/jobs.json` feed (reviewed public fields only). This lets the whole flow run live before any website integration.

## Adding another website

Implement the import endpoint in [docs/INTEGRATION.md](docs/INTEGRATION.md) on that site, add an entry with `"type":"http"` to `PUBLISH_TARGETS`, and store its token with `wrangler secret put`. Admins pick the target per submission.

## Tests

`npm test` (extraction, signatures, passwords) and `npm run e2e` (runs the Worker locally and checks signatures, allowlist, duplicate and concurrent deliveries, BSUID-only senders, login, and single publish under double approval against a mock site).

## Not in v1

Replies to employers, OCR/AI, group collection, CV handling, automatic publishing, per-sender rate limits. Add a privacy notice entry for WhatsApp intake and decide retention for rejected posts before launch.
