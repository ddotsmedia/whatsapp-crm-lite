# Deploy on a VPS with your domain

This runs the CRM and Caddy, which gets and renews the HTTPS certificate automatically, using Docker Compose. Data lives in a Docker volume (a SQLite file).

## 1. Before you start

- A VPS (Ubuntu 22.04/24.04, 1 vCPU / 1 GB RAM is enough to start) with Docker and the Compose plugin:
  `curl -fsSL https://get.docker.com | sh`
- A domain or subdomain (for example `crm.yourdomain.com`) with an **A record** pointing to the VPS IP. If the VPS has IPv6, add an AAAA record too.
- Ports **80 and 443** open in the firewall (`ufw allow 80,443/tcp && ufw allow 443/udp`).

## 2. Install (the image is built on your PC, never on the VPS)

On your **PC** (Docker Desktop running), in the repo folder:

```powershell
copy deploy\.env.production.example .env.production   # fill in DOMAIN, ACME_EMAIL and the WhatsApp values (this file is git-ignored)
.\scripts\deploy.ps1 -Server root@YOUR_VPS_IP
```

The script builds the image on your PC and prints its size. It then uploads it gzip-compressed along with `docker-compose.yml`, `deploy/Caddyfile` and `.env`, starts it on the VPS, and deletes the upload, old images and build cache there. The VPS only holds `/opt/whatsapp-crm` (three small files and backups) plus one image version. The VPS needs only Docker (`curl -fsSL https://get.docker.com | sh`); no source code or Node.js is needed there.

Create the first admin once:

```sh
ssh root@YOUR_VPS_IP "cd /opt/whatsapp-crm && docker compose exec app node dist/cli.js create-admin you@yourdomain.com 'a-long-password-12+' admin"
```

Open `https://crm.yourdomain.com/admin` for the admin panel; `https://crm.yourdomain.com/` is the public features page. To put the admin panel on its own subdomain, set `ADMIN_HOST` and `PUBLIC_URL` in `.env` and use `deploy/nginx.example.conf` (two server blocks). The first visit can take a few seconds while the certificate is issued.

## 2b. Shared VPS (other sites already use ports 80/443)

Don't run Caddy. Use `docker-compose.vps.yml`: the app listens only on `127.0.0.1:CRM_PORT`, a free local port you check first with `ss -ltnp`. Add `CRM_PORT=8790` (or whichever port is free) to `.env.production`. Then:

```powershell
.\scripts\deploy.ps1 -Server root@SERVER_IP -Dir /opt/ddotscrm -Compose docker-compose.vps.yml
```

Add the nginx site from `deploy/nginx-ddotscar.conf`, using the same port. Then run `nginx -t && systemctl reload nginx` and `certbot --nginx -d ddotscar.com -d www.ddotscar.com`. The container is capped at 512 MB RAM and 1 CPU. On the VPS, the script removes only dangling images and doesn't touch other projects' images or build cache.

On a VPS where Docker is installed as a snap (`snap list docker`), Docker cannot bind-mount folders under `/opt` and fails with "read-only file system". That is why `docker-compose.vps.yml` keeps backups in the named volume `crm-backups` rather than in `./backups`. To copy a backup out, run `docker cp whatsapp-crm:/app/backups/<file> .`.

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
| Update to latest code | On your PC: `git pull` then `.\scripts\deploy.ps1 -Server root@YOUR_VPS_IP` (migrations run automatically; old images are pruned) |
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
