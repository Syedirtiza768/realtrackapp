# WhatsApp sales assistant (WATI + Claude Haiku 5.5)

**Status:** live on prod since 2026-12-18 07:36 UTC (backend `wati2-sweepfix-20261218`, frontend `wati-4eeb41d5-20261218`). No WATI account connected at release. Not yet run against a live WATI workspace or the live Anthropic API.

Customers who message a business WhatsApp number on WATI are answered by Claude Haiku 5.5. Any number of WATI accounts (workspaces) can be connected from the `/whatsapp` page; nothing about WATI is configured on the server. The assistant searches the live parts catalogue through the app's Parts Search, shows real options with price, stock and fitment, and keeps the conversation moving. Once a buyer is close to ordering, or the chat needs a person, it hands the chat to a human sales agent in WATI. No inbound message is left without an answer.

## Flow

```
WATI "Message Received" webhook
  → POST /api/wati/webhook/<account secret>             (public; the secret picks the account)
  → wati_conversations / wati_messages (dedupe on whatsappMessageId)
  → BullMQ queue wati-inbound (delay WATI_DEBOUNCE_MS, 3 s: one reply per burst)
  → WatiConversationService.process (Redis lock per chat)
      → WatiAssistantService.run: Claude Haiku 5.5, medium effort, up to 6 tool rounds
           tools: search_parts, get_part_details, decode_vin,
                  save_customer_details, handoff_to_human
      → WATI sendSessionMessage (reply)
      → on handoff: WATI assign operator (account's handoff emails), status = human
cron every minute (leader only): any inbound message unanswered for the
account's max silence (180 s) → holding reply + handoff (reason no_reply)
```

Code: `backend/src/wati-assistant/`. UI: `/auto-parts/whatsapp` in the Auto Parts workspace (sidebar "WhatsApp assistant"; `/whatsapp` redirects there), `src/components/whatsapp/WhatsAppAssistantPage.tsx` + `WatiAccountsPanel.tsx`, built on the shared `stock/stockUi` kit.

## Connecting a WATI account

On `/whatsapp` → **WATI accounts** → **Connect a WATI account** (`whatsapp.manage`):

1. Name, the **API endpoint** and the **API token** from WATI → API Docs. The endpoint looks like `https://live-mt-server.wati.io/123456`; it must be https on a public host name.
2. Sales agents' WATI login emails (handoff targets) and the test WhatsApp numbers.
3. **Connect.** The page shows the account's webhook URL. In WATI → Webhooks, add it with the **Message Received** event. **Show webhook URL** shows it again later; **New webhook URL** replaces it and the old one stops working at once.
4. **Test connection** (an authenticated `getContacts` read).
5. Switch the mode from **Off** to **Test** and message the number from a test phone. Switch to **Live** only after testing; the page asks for confirmation.

The token is write-only: it is encrypted (AES-256-GCM, `TOKEN_ENCRYPTION_KEY`, as for eBay tokens) and never returned by the API. To move to another WATI workspace, connect a new account (or edit the endpoint and token), then untick **Connected** on the old one. Chats are kept per account.

On the WATI side, make sure new chats are not auto-assigned to a person (see below). WATI's "Connect AI Agents" add-on (registers the bot as an operator and sends events only for chats assigned to it) also works: set the account's bot operator email to the agent's operator email and give it the same webhook URL.

## Rollout modes (per account)

| Mode | Behaviour |
|---|---|
| `off` (default) | Every message is recorded; nobody is answered; staff work WATI as before. |
| `test` | Only the account's test numbers are answered. Everyone else is recorded only and left to staff. |
| `all` | Every customer is answered. |

User rule (2026-12-18): test on live with test numbers first, then switch to `all`. Switching is a click on `/whatsapp` (settings are cached for up to 30 s per backend process). A disconnected account answers nobody and its webhook returns 404.

## Part data: buyer-facing only

`search_parts` and `get_part_details` call `PartsSearchService.searchPublic` / `partPublic`. These go to the public PartsBazar360 endpoint **even when** `PARTSBAZAR360_SEARCH_API_KEY` is set, so seller names, seller base prices, hidden offers and Omni warehouse stock never reach a customer. `compactPart` / `compactDetail` drop seller-, source- and cost-like keys as a second guard. The staff "every sellable option" search (`/parts-search/options`) is not used.

Vehicle filters (`make`, `model`, `year`) are tried as facets first; if they narrow to nothing (catalogue spelling differs), the search is repeated with the vehicle words in the text query.

## Prices: the agent quotes, never the assistant

User rule (2026-12-18): the human agent quotes prices. The assistant finds out exactly what is needed, says what we have (part, brand, condition, in stock, fits), and hands over.

- **Claude never sees a price.** `compactPart` and `compactDetail` drop price, amount, currency, discount, shipping and total fields. Listed prices are recorded separately (`listedPrice`, `detailPrice`) as `seenParts` on the outbound message's `meta`.
- **Options first (user, 2026-12-18):** for any part request the assistant searches Parts Search and shows up to 4 numbered options (name, brand, part number, condition, stock, fit), never internal ids, then asks which one.
- **When the customer asks about price** (`asksForPrice`: English, Arabic, Urdu/Hindi, incl. "كم", "بكم", "سعر", "kitna", "qeemat"): if they have not seen options yet, it shows them (without prices) and asks which one; that counts as one of the two questions. If they already picked one, it hands off right away with reason `price_or_discount`. Otherwise it asks at most two short questions. The code enforces this: `priceAskState` counts the assistant replies since the first price question (reset by a handoff or agent note), passes the count to Claude, and after two replies hands off without calling Claude. The holding reply is in Arabic for Arabic-script customers and in English otherwise (`PRICE_HANDOFF_REPLY`).
- **The agent gets the listed prices.** At every handoff, `withPriceReference` appends the listed Parts Search prices to the summary: only the parts named in the summary or saved wanted part (by id or part number) if any, otherwise the 4 most recent finds marked unconfirmed. They appear on `/auto-parts/whatsapp` and in WATI as contact attributes `omni_handoff_summary` (summary without prices) and `omni_listed_prices`.
- **Final guard.** `containsPrice` checks every reply (currency codes and symbols in English, Arabic and Urdu, "price/cost N", "السعر N", Arabic-Indic digits). A reply that trips it is rewritten once; if it still contains a price it is not sent (kept as `meta.blockedReply`) and an agent takes the chat.
- Part links stay off for customers: the website shows prices.

Checked 2026-12-18: two real dry runs (Haiku 5.5 + live Parts Search) gave no price. One asked "which side?"; the other searched, then handed off with the listed prices in the summary. A rolled-back prod-schema run (question, question, forced handoff in Arabic, price in summary and WATI attribute, no price to the customer) passed 7/7.

## When it hands off

The model calls `handoff_to_human` with a reason: `ready_to_buy`, `price_or_discount`, `delivery_or_payment`, `sourcing_request`, `asked_for_human`, `complaint_or_order_issue`, `cannot_help`. The code adds `ai_error` (Claude failed, including no credit), `no_reply` (sweeper), and `turn_limit` (more than the account's daily reply limit, 40, in 24 h).

On handoff:
1. The customer gets the model's message, or the fixed holding reply.
2. The chat is assigned in WATI to one of the account's handoff emails, picked by a hash of the number so a customer keeps the same agent. If WATI does not know that agent ("Assignee Not Found"), the next email is tried, and the failure stays visible in `handoff_error` so the wrong email gets fixed. The client tries `PUT /api/ext/v3/conversations/{waId}/operator`, then legacy `POST /{tenant}/api/v1/assignOperator`.
3. `handoff_summary` (written by the model for the agent) and the reason go to the WATI contact as `omni_handoff_*` attributes and to the `/whatsapp` page.
4. If assignment fails, `handoff_error` says why and the page shows it in red. The chat is still marked human, so the assistant stays silent.

The assistant stays silent on a human chat. It answers again only if staff click **Hand back to assistant**, or if the account's hold time (24 h) has passed and WATI shows nobody (or the bot) assigned.

A chat that WATI shows as assigned to a human operator (any `operatorEmail` other than the account's bot operator email) is treated as human. **If the WATI workspace auto-assigns every new chat to a person, the assistant will never answer.** Three ways around it:

- turn auto-assignment off in WATI;
- register the bot as an operator and set the account's bot operator email; or
- turn on **Answer chats that WATI auto-assigns to an agent** (`answer_assigned_chats`, migration `1793810000000`). The assistant then ignores the assignment and stops only when an agent actually replies. Detecting that needs the **Session Message Sent** event (`sessionMessageSent` / `sessionMessageSent_v2`) ticked on the same webhook. A business message counts as an agent reply when it has an `operatorEmail` other than the bot's, no `chatbotTriggeredEventId`, and is not one of the assistant's own sends. The assistant's own sends are recognised by the `localMessageId` it passes to `sendSessionMessage`, marked in Redis `wati:sent:<id>` for 1 h before sending, or by the WATI message id stored on the outbound row. The chat then becomes human with reason `staff_replied`.

These rules apply in every mode: an agent reply always silences the assistant in that chat.

## Response time

Measured 2026-12-18 on the first test chat: 7.8 s and 12.7 s from WATI's webhook to our send. That was a 3 s debounce, about 2–5 Claude rounds of 1–2 s each, and part searches run one after another. Changes since: the debounce is 1.5 s (`WATI_DEBOUNCE_MS`), tool calls of one round run in parallel, and the prompt asks for search variants in one step. Model and effort stay pinned (Haiku 5.5, medium). Each inbound row stores `meta.webhookDelayMs` (arrival minus WATI's `timestamp`). Each reply stores `meta.timings` (`claudeMs` per round, `totalMs`), `meta.sinceInboundMs` (first unanswered message to reply ready) and `meta.sendMs`. The `/auto-parts/whatsapp` chat view shows "replied in N s".

## Model and cost

The model is pinned in `common/anthropic/anthropic.service.ts`: `claude-haiku-5-5`, effort `medium` (operator rule 2026-11-27). The stable system prompt and tools are cached. The per-chat facts (date, saved details, lead stage) are a mid-conversation system message, so the cached prefix is the same for every customer. History: the last 30 text messages. Earlier turns' tool calls are not replayed.

## Configuration

Per account (table `wati_accounts`, edited on `/whatsapp`): name, API endpoint, token (encrypted), webhook secret (encrypted, looked up by SHA-256), mode, connected flag, test numbers, handoff emails, bot operator email, business name (`PartsBazar360`), optional part link template (https, `{id}`), max silence (180 s), human hold (24 h), daily reply limit (40).

Server env (optional tuning only): `WATI_DEBOUNCE_MS` (3000), `WATI_CONCURRENCY` (4). The assistant also needs `ANTHROPIC_API_KEY` and `TOKEN_ENCRYPTION_KEY`, both already set on prod. Changing `TOKEN_ENCRYPTION_KEY` makes stored WATI tokens unreadable; re-enter them.

## API

All under the global `/api` prefix.

| Method | Path | Permission | Purpose |
|---|---|---|---|
| POST | `/wati/webhook/:secret` | public (secret path) | WATI Message Received webhook; the secret picks the account; 404 on an unknown secret or disconnected account |
| GET | `/wati/status` | `whatsapp.view` | Anthropic key set; chats and unanswered counts per account |
| GET | `/wati/accounts` | `whatsapp.view` | Connected accounts (no token, no secret) |
| POST | `/wati/accounts` | `whatsapp.manage` | Connect: `name`, `apiEndpoint`, `apiToken` required; returns `{account, webhookSecret}` |
| PATCH | `/wati/accounts/:id` | `whatsapp.manage` | Change settings or mode; `apiToken` only when replacing it |
| POST | `/wati/accounts/:id/test` | `whatsapp.manage` | Check endpoint + token against WATI |
| GET | `/wati/accounts/:id/webhook` | `whatsapp.manage` | `{path}` of the webhook URL |
| POST | `/wati/accounts/:id/rotate-webhook` | `whatsapp.manage` | New secret; the old URL stops working |
| GET | `/wati/conversations?accountId&status&stage&page` | `whatsapp.view` | 50 per page, newest inbound first |
| GET | `/wati/conversations/:id` | `whatsapp.view` | Chat and its messages |
| POST | `/wati/conversations/:id/return-to-bot` | `whatsapp.manage` | Let the assistant answer again |
| POST | `/wati/conversations/:id/take-over` | `whatsapp.manage` | Staff take the chat; the assistant stops |
| POST | `/wati/simulate` `{messages: string[], accountId?}` | `whatsapp.manage` | Dry run: calls Claude and part search, sends nothing |

## Data

Migration `1793800000000-CreateWatiAssistant` (new tables only).

- `wati_accounts`: connected WATI workspaces (see Configuration).
- `wati_conversations`: one row per (`account_id`, `wa_id`); `status` (`bot`/`human`), `lead_stage` (`new`/`browsing`/`interested`/`ready_to_buy`), `customer_details` jsonb, handoff fields, `last_inbound_at`, `last_reply_at`, `ai_turns`.
- `wati_messages`: `direction` `in`/`out`/`note`; inbound `wati_message_id` is unique (webhook retries are no-ops); `replied_at` NULL on an inbound row means unanswered; `meta` keeps tool calls, token usage and send errors.

Unanswered check:

```sql
SELECT a.name, c.wa_id, m.created_at, m.text
FROM wati_messages m JOIN wati_conversations c ON c.id = m.conversation_id
JOIN wati_accounts a ON a.id = c.account_id
WHERE m.direction = 'in' AND m.replied_at IS NULL ORDER BY m.created_at;
```

## Known limits

- Photos and voice notes are not read; the model is told the customer sent one and asks for the part number or hands off.
- WATI does not sign webhooks; the secret path segment is the only check. Use **New webhook URL** if a URL leaks.
- Replies use `sendSessionMessage`, which works only inside WhatsApp's 24-hour window. That always holds here, because every reply answers a fresh inbound message.
- The v3 assign route and the v1 fallback were written from WATI's public docs and are not yet checked against the live workspace.
- Anthropic credit ran out on 2026-12-05 (Publish Studio). If it is still empty, every chat is handed off with reason `ai_error`.
