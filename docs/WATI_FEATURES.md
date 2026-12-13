# WATI comparison (round 9)

Studied wati.io public pages (Dec 2026) and added what WATI has that this CRM lacked. Everything is off by default and sends stay simulated unless `SEND_MODE=live`.

## Added
| WATI feature | Here | Flag |
|---|---|---|
| Instagram automation + omnichannel inbox (Messenger) | `/meta/webhook`: IG and Page DMs land in the inbox (team routing, auto-assign and AI agent apply); text replies inside Meta's 24h window | `META_SOCIAL_ENABLED`, `META_PAGE_TOKEN` |
| Instagram comment automation | Keyword rules send one private DM reply per comment (Store alerts → Instagram & Messenger page) | same |
| Shopify / WooCommerce integration, custom notifications | `/store/webhook/shopify|woocommerce` (HMAC checked, idempotent): order confirmed / shipped / cancelled → mapped template | `STORE_ENABLED`, `SHOPIFY_WEBHOOK_SECRET`, `WOO_WEBHOOK_SECRET` |
| Abandoned cart recovery | Checkout without an order gets the recovery template after N minutes; later orders count as recovered | `CART_RECOVERY_MINUTES` |
| Notifications API | `POST /api/v1/notify {phone, template or template_id, params[]}` with an API key | none (API key) |
| Wati MCP | `POST /mcp` JSON-RPC: search_contacts, get_conversation, send_message, set_stage | `MCP_ENABLED` |
| Broadcast score / ban risk checker | Broadcast health page: score from opt-outs, failures, read rate, audience fatigue and template status | none |

## Already had
Click-to-WhatsApp ad attribution, chat button / widget / wa.me link and QR, no-code chatbot flows, automation workflows, broadcasts, catalog and orders, team inbox, AI agent with knowledge base, calling (stub), WhatsApp Flows forms, interactive messages, HubSpot / Sheets sync, webhooks + API, cost tracking.

## Skipped
TikTok DMs (API is closed to most businesses), AI voice agent, WhatsApp Coexistence (a Meta onboarding mode, not app code), Salesforce, pricing/ROI calculators (marketing tools).
