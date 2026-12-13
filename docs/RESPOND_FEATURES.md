# respond.io-style features (round 8)

Migration `0011_respond.sql`. Backend in `src/respond.ts`, UI in `public/respond.js`. Every external or AI call is off unless its flag is set, and messages stay simulated unless `SEND_MODE=live`.

| Feature | Where | Works out of the box | Needs a flag / key |
|---|---|---|---|
| Click-to-WhatsApp ad attribution | Ad leads page; contact `source`, `ad_id`, `ad_headline` | Yes: the `referral` on inbound messages is stored and reported (leads, replied, customers, revenue per ad) | none |
| AI writing help | Composer: Draft, Fix grammar, Shorter, Change tone, Translate | Buttons show "AI is off" | `AI_ENABLED=1` + `AI_API_KEY` |
| Teams + routing + closing categories | Teams page; contact panel | Yes: keyword → team → least-busy member, default team; close with category and note | none |
| GDPR | Contact panel: Export / Erase (admin); Sync & channels: retention days | Yes | none |
| Workflows | Workflows page | Yes: triggers `contact.created`, `message.received`, `stage.changed`, `tag.added`, `field.updated`, `conversation.closed`; steps send, assign, set_field, tag, wait, branch, http, close, stop; test run + run log | HTTP step: `WORKFLOW_HTTP_ENABLED=1` (otherwise logged as skipped) |
| AI agent | Knowledge base page; replies on inbound | Knowledge base editing works; agent stays silent | `AI_AGENT_ENABLED=1` + AI key. Hands off when asked for a person, when the answer isn't in the KB, or on error; optional `AGENT_HANDOFF_TEAM`. URL import: `KB_URL_IMPORT=1` |
| Google Sheets sync | Sync & channels | Dry-run log with the payload | `SHEETS_SYNC_ENABLED=1` + `SHEETS_WEBHOOK_URL` (Apps Script below) |
| HubSpot sync | Sync & channels | Dry-run log | `HUBSPOT_SYNC_ENABLED=1` + `HUBSPOT_TOKEN` (private app, contacts write scope) |
| Telegram channel | `POST /telegram/webhook`; chats appear in the inbox | Returns 404 | `TELEGRAM_ENABLED=1` + `TELEGRAM_WEBHOOK_SECRET`; real replies also need `TELEGRAM_BOT_TOKEN` + `SEND_MODE=live` |

## Google Sheets (Apps Script web app)
Extensions → Apps Script in your sheet, paste, then Deploy → Web app (anyone with the link) and put the URL in `SHEETS_WEBHOOK_URL`:
```js
function doPost(e) {
  const c = JSON.parse(e.postData.contents), sh = SpreadsheetApp.getActiveSheet();
  const cols = ["id","name","phone","email","company","stage","source","deal_value","channel","created_at"];
  if (sh.getLastRow() === 0) sh.appendRow(cols);
  const ids = sh.getRange(1, 1, sh.getLastRow(), 1).getValues().map(r => String(r[0]));
  const i = ids.indexOf(String(c.id)), row = cols.map(k => c[k] ?? "");
  i > 0 ? sh.getRange(i + 1, 1, 1, cols.length).setValues([row]) : sh.appendRow(row);
  return ContentService.createTextOutput("ok");
}
```

## Telegram
Create a bot with @BotFather, then register the webhook with your secret:
`https://api.telegram.org/bot<TOKEN>/setWebhook?url=https://your-host/telegram/webhook&secret_token=<TELEGRAM_WEBHOOK_SECRET>`

## Not built (from the research)
MCP server, Instagram/Messenger channels, voice AI, SSO, multiple workspaces.
