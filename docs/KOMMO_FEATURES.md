# Kommo comparison (round 12)

Studied kommo.com public pages (Dec 2026: product overview, CRM pipeline, Salesbot, Kommo AI, booking) and added what Kommo has that this CRM lacked. SleekFlow was already covered in round 10 (`docs/SLEEKFLOW_FEATURES.md`). No AI or paid services; WhatsApp sends stay simulated unless `SEND_MODE=live`. Code: `src/kommo.ts`, `public/kommo.js`, migration `0016_kommo.sql`.

## Added
| Kommo feature | Here |
|---|---|
| Multiple pipelines, custom stages | Pipelines & booking page: any number of pipelines, stages with type (open/won/lost), win %, position. Default "Sales" pipeline seeded. |
| Leads/deals as their own records | Deals page: kanban per pipeline, a contact can have several deals, value, owner. |
| Won / lost with loss reasons | Moving to a Lost stage asks for a reason (editable list). |
| Digital pipeline (stage automations) | Per stage: send text, send template, create task, add tag, assign user, connector event. Runs when a deal enters the stage. |
| Unsorted / incoming leads | Toggle: first-time WhatsApp contacts wait in Deals › Incoming until accepted (goes to first stage, assigned to you) or declined. |
| Rotting deals | "Rot after N days" per stage; idle deals are flagged orange and listed by the copilot. |
| Sales analytics + goals | Sales report: win rate, won value, avg days to win, weighted forecast (value × stage %), loss reasons, monthly goal progress per agent. |
| Kommo Copilot / AI analyst | Rule-based "next best actions": rotting deals, deals waiting for a reply, incoming leads, overdue tasks, deals with no next task. |
| Booking pages | Public `/book/:slug`: free slots by weekday/hours/time zone, books an appointment (existing reminders apply), optional deal, WhatsApp confirmation. |

Connector events added: `deal.created`, `deal.stage`, `deal.won`, `deal.lost`, `deal.automation`, `booking.created`.

Note: "Send text" automations and booking confirmations only go out inside the 24-hour window; use a template for cold contacts.

## Already had
Unified inbox (WhatsApp, Instagram, Messenger, Telegram, web chat), Salesbot-like chatbot flows and workflows, AI agent + summaries, broadcasts, tasks, appointments with reminders, lead forms, custom fields, CTWA ad attribution, roles, API/webhooks.

## Skipped
TikTok channel, AI multi-agents and AI booking agent (need a paid LLM; the existing AI agent can be pointed at booking links), Kommo marketplace widgets.
