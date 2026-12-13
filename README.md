# WhatsApp CRM lite

Standalone, self-hosted WhatsApp CRM built on the official Meta WhatsApp Cloud API. Messages arrive through a signed webhook and become conversations in a shared team inbox.

Built on **NestJS** (Node 22+) with a local SQLite database file. It runs entirely on your own PC; no cloud account is needed.

**Stack:** NestJS 12 (Express), SQLite (`node:sqlite`, WAL), scheduled background jobs (`@nestjs/schedule`), live inbox updates over WebSockets (socket.io at `/realtime`), rate limiting (`@nestjs/throttler`), security headers (helmet), Swagger API docs at `/docs`, health check at `/health`.

## Features

**Phase 1 (done)**
- Inbox of conversations, one per contact. Shows unread counts and a preview of the last message.
- Contact profile with name, company, email, private notes, pipeline stage, assignee and tags.
- Search by name, phone, company, email or username. Filter by stage, tag, assignee (me / unassigned / a person), unread and date.
- Team users with admin and agent roles. Admins add, disable and reset users, manage tags, and block contacts. Every change is recorded in an activity log.
- Reliable intake. The webhook checks Meta's `X-Hub-Signature-256` signature and accepts only allowlisted numbers. Each message is stored exactly once, even under retries or concurrent deliveries. Contacts are keyed by business-scoped user ID, so contacts without a phone number work. Attachments are streamed only to signed-in users.

**Phase 2 (done):** Reply from the inbox. Free text is allowed inside the 24-hour window. Outside it, you can send only approved templates (with parameters). Monthly caps on sends. Delivery receipts (sent / delivered / read / failed). STOP/START opt-out. Quick replies, where `{{name}}` is replaced with the contact's name.
**Phase 3 (done):** CSV export of contacts. CSV import that creates or updates contacts by phone and handles tags and opt-in. A dashboard with new contacts, open conversations, follow-ups due, messages per day, average first response time, the pipeline, team workload and monthly usage.
**Phase 4 (done):** Connectors, which are outgoing webhooks with an HMAC signature (`X-CRM-Signature`), a durable retry queue and a delivery log. A REST API secured by API keys (`/api/v1/contacts`, `/api/v1/contacts/{id}/messages`). Broadcasts with templates, sent only to opted-in contacts filtered by tag or stage, with a stop button and a monthly broadcast cap.
**Phase 5 (done):** An away message outside business hours, sent at most once per 12 hours per contact. Mark conversations done; a new message reopens them. Follow-up dates with a "due" filter. Merging duplicate contacts, with the merged identity's future messages routed to the kept contact. Unread count in the browser tab and desktop notifications.

**Round 2 (done):** Send images and files from the inbox (uploaded to Meta in live mode; type and size limits enforced). Keyword auto-replies (contains or exact match, with hit counts). Scheduled messages with a cancel option. Saved filter views for each user. Multiple WhatsApp numbers, labelled with `NUMBER_LABELS` and filterable in the inbox.

**Round 3 (done):** WhatsApp reply buttons (up to 3) and lists (up to 10). Automatic assignment of new conversations to the least busy person. Custom contact fields, editable in the side panel and mapped from CSV columns of the same name. A Good / Okay / Bad satisfaction survey when a chat is marked done, with ratings shown on the dashboard and per agent. Internal team notes shown inside the conversation.

**Round 4 (done, based on features common in other WhatsApp CRMs):**
- Chatbot menu flows started by a keyword. Each flow has steps with buttons, and steps can add tags, set the stage, assign the chat, or hand over to a person.
- A deals pipeline board with drag and drop and deal values.
- Alerts for chats waiting longer than a set time without a reply.
- Follow-up drip sequences.
- A WhatsApp click-to-chat link generator and a website chat button (`/widget.js`).
- `/shortcut` + Tab quick replies and dark mode.

**Round 5 (done): a redesigned interface.**
- A sidebar layout with contact avatars, read ticks, day separators, toasts, and light and dark themes.
- A Home page with a setup checklist and progress ring.
- A Contacts table with bulk tag, stage, assign, done and opt-in actions.
- A Reports page with a message-volume chart, a "when customers message you" heatmap, and charts for tags, deal value, agents and message types.
- Dashboard charts and usage meters.
- WhatsApp phone previews for templates, broadcasts and the website button.

**Round 6 (done):** Team tasks with due dates (per conversation and a Tasks page). A product catalog and orders taken in chat, with status tracking and an optional order summary sent to the customer. Snooze and pin conversations. Starred messages and search inside all messages. An admin audit log with CSV export. QR codes for the click-to-chat link (generated locally). Broadcast delivered / read / replied stats. A live "also viewing" warning when two agents open the same chat.

**Job post intake (for job websites such as ddotsmediajobs.com):** choose one or more WhatsApp numbers as job intake numbers on the **Job waiting list** page. Every message sent to those numbers becomes a job post on the waiting list instead of a normal chat. Follow-up messages within 15 minutes, including images, join the same post. Rule-based extraction fills in the title, company, location, salary, email and phone, and admins can edit those fields. Admins approve, reject, or ask the sender for missing details over WhatsApp. An optional thank-you reply can be sent. Approved posts are sent as signed `job.approved` events to any connector, such as your job website's import endpoint.

**Sending is simulated by default** (`SEND_MODE = "simulate"`). Replies are recorded but never sent to Meta, so nothing is delivered or billed. Set `SEND_MODE = "live"` with a `WHATSAPP_ACCESS_TOKEN` only when you are ready.

## Public links and admin panel

| What | URL |
|---|---|
| Features page (public) | `https://crm.example.com/` |
| Lead form (public) | `https://crm.example.com/f/<slug>` |
| Live chat / chat button (public) | `/chat/*`, `/livechat.js`, `/widget.js` |
| Webhooks and REST API (public, signed / API key) | `/webhook`, `/meta/webhook`, `/api/v1/*` |
| Admin panel (login required) | `https://admin.example.com/admin` or `https://crm.example.com/admin` |

Set `ADMIN_HOST=admin.example.com` to serve the admin panel and its API only on that hostname (the public host returns 404 for them), and `PUBLIC_URL=https://crm.example.com` so links shown in the admin panel use the public domain. Without `ADMIN_HOST`, one domain serves both: public pages at `/`, admin at `/admin`. See `deploy/nginx.example.conf`.

## Run locally

```sh
npm install
cp .env.example .env
npm run build
npm run create-admin -- you@example.com a-long-password admin   # also creates/migrates data/crm.sqlite
npm start                                                       # public: http://localhost:8787/  admin: http://localhost:8787/admin  (API docs: /docs)
node scripts/send-test-message.mjs "Hello, I need a quote" AE.1 # fake incoming WhatsApp message
```

Settings live in `.env` (see `.env.example`). Pipeline stages are set by `STAGES`. Database migrations run automatically on start (`npm run migrate` runs them by hand).

**Next steps for larger teams (not done yet):** Postgres instead of SQLite, Redis for the job queue and multi-instance WebSockets, and a React front end.

## Deploy on a VPS

See [docs/DEPLOY.md](docs/DEPLOY.md): Docker Compose with Caddy for automatic HTTPS on your domain, plus backups and updates.

## Connect real WhatsApp (later)

Create a Meta developer app with the WhatsApp product, set `META_APP_SECRET`, `WEBHOOK_VERIFY_TOKEN`, `ALLOWED_PHONE_NUMBER_IDS` (and optionally `WHATSAPP_ACCESS_TOKEN` for media), and point the webhook to `https://<host>/webhook`, subscribed to `messages`. A public HTTPS host is needed for this step.

## Tests

`npm test` covers the crypto unit tests. `npm run e2e` starts the app locally and checks signatures, allowlist, duplicate and concurrent delivery, contacts without a phone number, unread tracking, filters, tags, roles and blocking.

## Advanced options (all off by default)
Each is switched on in `.env` (see `.env.example`); nothing calls a paid service unless its key **and** flag are set.
- **Media archive** (`MEDIA_ARCHIVE=1`): inbound attachments are copied to local disk (`data/media`) or any S3-compatible bucket (`S3_BUCKET`, works with AWS, MinIO, R2, B2). The inbox then serves the archived copy.
- **respond.io-style extras** (see [docs/RESPOND_FEATURES.md](docs/RESPOND_FEATURES.md)): Click-to-WhatsApp ad lead report, AI writing help in the composer, sales/support teams with keyword routing and closing categories, GDPR export/erase/retention, event workflows (branch, wait, HTTP), AI agent with knowledge base and handoff, Google Sheets/HubSpot sync, Telegram channel. External/AI parts are off by default.
- **AI assistant** (`AI_ENABLED=1` + `AI_API_KEY`): "Summarize" and "Extract lead details" in the contact panel. Any OpenAI-compatible API (`AI_BASE_URL`, `AI_MODEL`).
- **Voice-note transcription** (`TRANSCRIBE_ENABLED=1`): Whisper-style `/audio/transcriptions`; transcript shows under the voice note.
- **Image OCR** (`OCR_ENABLED=1`): text in inbound images via a vision model; shown under the image.
- **Real-time inbox**: already built in (Socket.IO at `/realtime`); enriched messages push an update too.
- **Metrics** (`METRICS_ENABLED=1`, optional `METRICS_TOKEN`): Prometheus text at `/metrics`.
- **Job queue**: media processing runs in an in-process queue with retries; set `REDIS_URL` to use Redis instead.
- **Docker add-ons**: `docker compose -f docker-compose.yml -f docker-compose.extras.yml --profile monitoring up -d` adds Prometheus + Grafana (dashboard included); profiles `redis` and `minio` too. `deploy/nginx.example.conf` is an Nginx alternative to Caddy.

## Round 7 features
Consent log (every opt-in/out, keyword vs team, CSV export) · installable PWA with push alerts (🔔 in the sidebar) · appointments with reminders · payment links (Stripe, custom URL, or demo checkout) · Meta template sync + approval status (rejected/paused templates are blocked) · per-message cost estimates (editable rate table) · WhatsApp Flows forms (Flow JSON generator, responses update the contact) · agent leaderboard · broadcast A/B tests · call log (calling is a stub behind `CALLING_ENABLED`). Subscribe the Meta webhook to `message_template_status_update` and `calls` too. Migration `0009_round7.sql` runs on start.
