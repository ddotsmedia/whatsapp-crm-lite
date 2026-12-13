# SleekFlow comparison (round 10)

Studied sleekflow.io public pages (Dec 2026) and added what SleekFlow has that this CRM lacked. No AI or paid services; live chat is off by default and WhatsApp sends stay simulated unless `SEND_MODE=live`. Code: `src/sleek.ts`, `public/sleek.js`, `public/livechat.js`, migration `0013_sleek.sql`.

## Added
| SleekFlow feature | Here | Flag |
|---|---|---|
| Ticketing system | Tickets page: per-contact tickets with status, priority, assignee; `ticket.created/updated` connector events | none |
| Coupon marketing | Coupon campaigns, one unique code per contact (optionally sent as text), redeem with expiry check | none |
| Birthday / loyalty messages | Date rules: yearly template on a custom date field (e.g. Birthday) to opted-in contacts, once per year | none |
| Restock messages | Product stock + waitlist; stock going 0 → >0 sends the restock template | none |
| HTML web form generator / lead capture | Hosted forms at `/f/:slug` (iframe embeddable): contact + tag + optional welcome template, honeypot, rate limited | none |
| Live chat widget for websites | `<script src="/livechat.js">` → `/chat/start|send|poll`; visitors land in the Inbox (channel `webchat`), routing / auto-assign / AI agent apply | `WEBCHAT_ENABLED` |
| Campaign ROI tracking | Revenue, buyers and conversion per broadcast (orders within 7 days) | none |
| CX intelligence (conversation mining) | Rule-based topics (`CX_TOPICS`), sentiment, top words, most-negative contacts | none |

Also fixed: `widget.js` / `livechat.js` now send `Cross-Origin-Resource-Policy: cross-origin` so other sites can load them (helmet's default blocked this).

## Already had
Omnichannel inbox (WhatsApp, Instagram, Messenger, Telegram), Click-to-WhatsApp ads, interactive buttons/lists, WhatsApp Flows forms, AI agent with knowledge base, flow builder + workflows, broadcasts and segments, order/payment/booking/shipping notifications, catalog + payment links + orders, lifecycle stages and owners, Shopify / HubSpot / Sheets, API, analytics, roles, wa.me link and button generator.

## Skipped
SMS, Viber, LINE, WeChat, TikTok, Gmail/Outlook (each needs a paid or approved external account), WhatsApp carousels (needs Meta-approved carousel templates), VTEX and Salesforce, VoIP calls (calling stub already exists), Blue Tick (a Meta application, not code), pricing calculator (marketing tool).
