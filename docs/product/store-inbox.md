# Inbox for every Fashion store, with reply drafts by Claude

**Status (2026-12-26):** **live since 18:15 UTC, reply drafts off for every store** (PR #205; release notes in `docs/architecture/deployment.md`). Release 2 of the Fashion plan from the meeting of 2026-12-26. Reply drafts are off for every store until someone switches them on.

Page: `/fashion/inbox` (menu "Inbox"). Code: `StoreInboxPage.tsx`, `QuestionPanel.tsx`, `inboxApi.ts`; `backend/src/store-lists/store-inbox.*`, `reply-draft.util.ts`.

## The list

- Buyer questions about listings from every connected Fashion store the user may see, with a store dropdown. Period 7, 30 or 90 days (eBay keeps 90).
- **Order:** unanswered first, the longest waiting on top; then the rest, newest first. Red after 24 hours.
- **"Replied on eBay":** eBay's question list can keep a question as unanswered although someone replied in eBay's own messages (3 of 5 at The Fashion Story on 2026-12-26). The eBay inbox knows; its `ExternalMessageID` is the question's `MessageID`. Such a question does not count as waiting.
- The buyer's newest order in that store is shown, first of all one of the same item.
- A store that cannot be read is named with the reason; the others still show. Stores with an expired login are named.
- At most 600 questions per store are read; the page says when there are more. Reads are kept for two minutes and stop when fewer than 500 Trading calls are left for the day (as in the store workspace).
- **Not in the list:** messages that are not a question about a listing, and eBay's own. They stay in each store's **Messages → eBay inbox**.

## Opening a question

Shows what both sides wrote before (from eBay's copy of the message; opening it here does not mark it read on eBay), the question, its pictures, and the answer box. Sending uses the same route and log as the store's Messages view.

## Reply drafts

**A person always sends.** The draft only fills the answer box; it never replaces something the person typed. No code path sends a draft by itself.

**Off until switched on, per store** (`store_message_settings.reply_drafts`), with `store_workspace.messages.automate`. Before that no question goes to Claude.

**Always a person, never a draft:** returns, refunds, cancellations, address changes, authenticity, complaints. Checked twice:
1. Clear English words (`PERSON_WORDS`) decide before Claude is asked, so such a message is not sent to Claude at all.
2. Claude sorts everything else, in any language. If it names one of these topics, the server drops any text it wrote.

Also a person: dealing outside eBay, a price only the store can agree to, holding an item, and anything the facts do not answer. The panel says why, and what has to be looked up.

**Several waiting messages** of one buyer about one item get one draft. If one of them needs a person, all do.

**What Claude is given:**

| Source | Facts |
| --- | --- |
| eBay, live (`GetItem`) | title, SKU, price, stock, offers accepted, condition, specifics, handling time, item location, shipping services with cost and days, countries not shipped to, description (first 4,000 characters) |
| Catalogue, by SKU | measurements, only complete ones with a sure unit |
| Orders of this buyer in this store, 120 days | item, status, order, send-by, shipped and delivered dates, carrier, tracking number |
| eBay messages | the last 10 earlier messages of the conversation (one about an address change is left out) and the question |

The buyer's name, address, e-mail and eBay user name are not added. What a buyer writes in a message is sent as written.

**Checks on the draft:** at most 2,000 characters, no e-mail address, no link outside eBay, no placeholder; otherwise it is dropped. Numbers that are in none of the facts are listed for the person to check. A buyer's message is treated as something to answer, not as instructions. For a question that is not in English the panel also shows a translation.

**Model:** `claude-haiku-5-5`, effort medium, as everywhere (`AnthropicService`). About 3,000 tokens in and 600 out, 2 to 8 seconds. A draft is kept 6 hours; "Draft again" writes a new one.

**No draft** (no key, no credit, Claude not reachable): the panel says so and the person writes the answer.

## What is stored

`store_reply_drafts`: question number, topic, why a person is needed, the draft, and what was then sent, by whom. The buyer's own words are not stored. The page counts per store how many drafts went out unchanged in 30 days. This is the evidence for the later step, automatic replies on the topics whose drafts need no correction; that step is not built.

## Rights

| Action | Needs |
| --- | --- |
| See the inbox | `store_workspace.orders.view` (or `orders.view`) and Fashion access; the menu item needs `fashion.stores.view` |
| Get a draft, send an answer | the right to answer buyers, and access to operate that store |
| Switch drafts on or off | `store_workspace.messages.automate`; customised roles need it by hand |

## API (`/api/store-workspace/fashion/…`, with `organizationId`)

| Route | Does |
| --- | --- |
| `GET inbox?status=waiting\|all&days=&refresh=yes` | the list, the stores, the draft switches |
| `GET :storeId/conversation?messageId=&days=` | what was written before |
| `POST :storeId/questions/draft` `{messageId, days?, again?}` | one draft; the server reads the question from eBay itself |
| `POST :storeId/reply-drafts` `{enabled}` | the switch |

## Before the first store is switched on

1. Tell the team that the question text goes to Anthropic.
2. Switch on one store. Compare about 20 drafts with what the team would have written.
3. After about two weeks look at how many went out unchanged, per topic.
