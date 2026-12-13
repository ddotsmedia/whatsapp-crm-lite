# Whapi-style store flows (round 11)

Compared with usewhapi.com (a Shopify WhatsApp app on the official Cloud API). Everything is off by default and needs `STORE_ENABLED=1`; WhatsApp sends stay simulated unless `SEND_MODE=live`.

| Feature | How | Flag |
|---|---|---|
| COD order confirmation | New order -> "COD confirm" template (add Confirm / Cancel quick-reply buttons in Meta). The reply (button or typed yes/confirm/no/cancel) is saved on the order, emits `order.confirmed` / `order.cancelled` connector events, and stops other auto-replies. Unanswered after 7 days -> expired. | `ORDER_CONFIRM_ENABLED` |
| Shopify write-back | Adds tag `whatsapp-confirmed` / `whatsapp-cancelled` (GraphQL `tagsAdd`), optional auto-cancel. Without the flag it logs `skipped`. | `SHOPIFY_WRITE_ENABLED`, `SHOPIFY_SHOP`, `SHOPIFY_ADMIN_TOKEN`, `ORDER_CONFIRM_AUTO_CANCEL` |
| Review requests | Order shipped -> "Review request" template after `REVIEW_REQUEST_DAYS` (default 3). Cancelled orders are skipped. | `REVIEW_REQUEST_ENABLED` |
| Flow reporting | Store flows page / `GET /api/store-flows?days=30`: per flow sent, delivered %, read %, failed, stop replies, plus confirmation, review and cart-recovery outcomes. | none |

Set the templates on **Store alerts** (events "COD confirm" and "Review request"). Migration `0014_whapi.sql`.

Already in the app (not rebuilt): abandoned cart recovery, shipping update with tracking link, order alerts, back-in-stock alerts, coupons, chat button/widget, lead forms + consent log, broadcasts/segments, team inbox with auto-assign and agent leaderboard, multiple numbers, MCP server, template sync.

Skipped: AI order taking from the catalog (needs a paid AI model; the AI agent with knowledge base already covers Q&A), WhatsApp Business App coexistence (Meta onboarding, not app code), Whapi.cloud-style unofficial QR gateway (breaks WhatsApp terms).
