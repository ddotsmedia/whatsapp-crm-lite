# Outgoing webhooks (connectors)

Ddotscrm POSTs signed JSON to your URL when something happens, e.g. a customer sends a WhatsApp message.

## 1. Register a URL
Admin panel › **Settings** › **Connectors (outgoing webhooks)**: enter a name, the URL (must be `https://`) and the events (e.g. `message.received`).
The **secret is shown once** when you save. Store it on the receiver (e.g. `DDOTSCRM_WEBHOOK_SECRET`). For workspaces other than main, add the connector inside that workspace.

Events: `message.received`, `message.sent`, `contact.created`, `contact.updated`, `deal.*`, `job.*`, `booking.created`.

## 2. Payloads
Headers: `content-type: application/json`, `x-crm-event: message.received`, `x-crm-delivery: <id>`, `x-crm-signature: sha256=<hex>`.

Text message:
```json
{
  "event": "message.received",
  "at": "2026-12-14T03:45:10.123Z",
  "data": {
    "contact_id": 42,
    "message_id": 1187,
    "wa_message_id": "wamid.HBgMOTcxNTAwMDAwMDAxFQIAEhgg",
    "phone_number_id": "123456789012345",
    "from": "971500000001",
    "name": "Sara",
    "type": "text",
    "body": "Hiring: Sales executive, Dubai, AED 6000",
    "media": null
  }
}
```

Image or PDF (`type` is `image` or `document`; `body` is the caption, or null):
```json
{
  "event": "message.received",
  "at": "2026-12-14T03:46:02.511Z",
  "data": {
    "contact_id": 42,
    "message_id": 1188,
    "wa_message_id": "wamid.HBgMOTcxNTAwMDAwMDAxFQIAEhgh",
    "phone_number_id": "123456789012345",
    "from": "971500000001",
    "name": "Sara",
    "type": "document",
    "body": "Job poster",
    "media": { "mime": "application/pdf", "filename": "poster.pdf", "url": "/api/v1/messages/1188/media" }
  }
}
```
Buttons/list replies arrive as `type: "interactive"` with the chosen title in `body`.

## 3. Verify the signature
`x-crm-signature` is `sha256=` + hex HMAC-SHA256 of the **raw request body** with the connector secret. Compare before parsing JSON, in constant time:
```js
import crypto from "node:crypto";
const expected = "sha256=" + crypto.createHmac("sha256", process.env.DDOTSCRM_WEBHOOK_SECRET).update(rawBody).digest("hex");
const ok = sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
```
Reply 2xx quickly. Non-2xx or timeouts (10 s) are retried with backoff, up to 8 attempts; use `x-crm-delivery` to ignore duplicates.

## 4. Fetch media
Media is not in the payload. Download it with your API key (Settings › API keys):
```
GET https://<your-ddotscrm-host>/api/v1/messages/1188/media
Authorization: Bearer <DDOTSCRM_API_KEY>
```
The response is the file bytes with its `content-type`. Fetch it soon after the event: Meta media links expire after a while, unless media archiving is on.

## Replying
`POST /api/v1/contacts` (phone) then `POST /api/v1/contacts/{id}/messages` with `{ "text": "..." }`. Free text only works within 24 h of the customer's last message.
