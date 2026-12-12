# Deploy on a VPS with your domain

This runs the CRM and Caddy, which gets and renews the HTTPS certificate automatically, using Docker Compose. Data lives in a Docker volume (a SQLite file).

## 1. Before you start

- A VPS (Ubuntu 22.04/24.04, 1 vCPU / 1 GB RAM is enough to start) with Docker and the Compose plugin:
  `curl -fsSL https://get.docker.com | sh`
- A domain or subdomain (for example `crm.yourdomain.com`) with an **A record** pointing to the VPS IP. If the VPS has IPv6, add an AAAA record too.
- Ports **80 and 443** open in the firewall (`ufw allow 80,443/tcp && ufw allow 443/udp`).

## 2. Install

```sh
git clone https://github.com/ddotsmedia/whatsapp-crm-lite.git
cd whatsapp-crm-lite
cp deploy/.env.production.example .env
nano .env            # set DOMAIN, ACME_EMAIL and the WhatsApp values; keep SEND_MODE=simulate at first
docker compose up -d --build
docker compose exec app node dist/cli.js create-admin you@yourdomain.com 'a-long-password-12+' admin
```

Open `https://crm.yourdomain.com`. The first visit can take a few seconds while the certificate is issued.

## 3. Connect WhatsApp (Meta)

In your Meta developer app, open WhatsApp, then Configuration:
- Callback URL: `https://crm.yourdomain.com/webhook`
- Verify token: the `WEBHOOK_VERIFY_TOKEN` from `.env`
- Subscribe to the **messages** field.

Put your number's **Phone number ID** (from WhatsApp, then API Setup) in `ALLOWED_PHONE_NUMBER_IDS`. For the job waiting list, also pick that number on the **Job waiting list** page, or set `JOB_INTAKE_NUMBERS`. After any `.env` change, run `docker compose up -d`.

Set `SEND_MODE=live` only when you want replies to really be sent. Live sending is billed by Meta.

## 4. Send approved jobs to your job website

On **Settings**, then Connectors, add your site's import URL with the event `job.approved`. Each request is signed with the `X-CRM-Signature` header (HMAC-SHA256 of the body using the secret shown once). Your site should verify the signature, then create the job.

## 5. Day-to-day

| Task | Command |
| --- | --- |
| Update to latest code | `git pull && docker compose up -d --build && docker image prune -f && docker builder prune -f` (migrations run automatically; the prune steps delete old images and build cache so disk use stays flat) |
| Logs | `docker compose logs -f app` |
| Backup (safe while running) | `docker compose exec app node dist/cli.js backup /app/backups/crm-$(date +%F).sqlite` (file appears in `./backups`) |
| Restore | `docker compose stop app`, copy the backup into the volume as `crm.sqlite`, `docker compose start app` |
| Add a user | `docker compose exec app node dist/cli.js create-admin name@x.com 'password' agent` |

Tip: add the backup command to a daily cron job and copy `./backups` off the server.

## Keeping disk use small

- The app image is built on `node:22-alpine` in two stages. Only compiled code and production dependencies (about 20 MB) are copied in; TypeScript, npm, tests, sources and docs are left out. The final image measures about **265 MB on disk** (most of that is the Node.js runtime itself), plus about 50 MB for `caddy:2-alpine`.
- Container logs are capped at 3 × 10 MB per service.
- Check usage any time with `docker system df`. `docker system prune -f` removes stopped containers, unused images and build cache, but keeps your data volumes.

## Security notes

- Never commit `.env`. It holds your Meta secret and token.
- Only ports 80 and 443 are exposed; the app itself is reachable only through Caddy.
- Rate limiting uses the real visitor IP (`TRUST_PROXY=1`).
- API docs are public at `/docs` (they describe the API only; every call needs an API key).
