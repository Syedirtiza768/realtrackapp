# eBay Marketplace Account Deletion (2026-12-06)

Status: **live on production since 2026-12-06 10:36 UTC** (backend image
`realtrackapp-backend:ebay-account-deletion-c180ddd8-20261206`, branch
`feat/ebay-account-deletion` c180ddd8, on `main` since 2026-12-06 as `b535d1ba`). The
erasure plan below is a **proposal awaiting the owner's approval**; no erasure
code exists.

eBay requires every production keyset that stores eBay user data to subscribe
to Marketplace Account Deletion notifications and remove the user's data when
they close their eBay account
(<https://developer.ebay.com/marketplace-account-deletion>). Without a working
endpoint the keyset can be marked non-compliant.

## Endpoint

Registered URL (portal, keyset `IrtizaHa-listingp-PRD-…`):
`https://app.omnicoreholding.com/api/ebay/account-deletion`. Host nginx already
sends `/api/` to the backend, so no proxy change is needed. The path was chosen
over `/ebay/account-deletion`, which the frontend container answers with the
SPA's `index.html`.

Code: `backend/src/integrations/ebay/account-deletion/`.

| Method | Behaviour |
|--------|-----------|
| GET `?challenge_code=X` | 200, `Content-Type: application/json`, body `{"challengeResponse":"<hex>"}` where hex = SHA-256(X + `EBAY_VERIFICATION_TOKEN` + endpoint URL), UTF-8, in that order. Written with `res.end` (no BOM, no whitespace, no charset suffix, no interceptor). 400 without `challenge_code`; 503 if the token is unset or not 32–80 chars of `[A-Za-z0-9_-]`. |
| POST | Decodes `x-ebay-signature` (base64 JSON `{alg,kid,signature,digest}`), fetches eBay's public key for `kid` (Notification API `getPublicKey`, application token, cached 1 h, failures remembered 5 min), verifies the ECDSA/SHA-1 signature over the raw body, falling back to `JSON.stringify(body)` as eBay's Node SDK does. **412** when the signature is missing, malformed or wrong (eBay's documented code). **500** when the key cannot be fetched, so eBay retries. Valid `MARKETPLACE_ACCOUNT_DELETION` → insert into `ebay_account_deletion_requests` with `ON CONFLICT (notification_id) DO NOTHING` → **204**. Other topics → 204, not stored. |

Both routes are `@Public()` and skip the throttler. Logs carry notification
id, topic, event date and outcome (`queued`, `duplicate`, `ignored_topic`,
`invalid_signature`, `missing_or_malformed_signature`,
`public_key_unavailable`). eBay username, user id and EIAS token are stored
but never logged.

### Configuration

| Variable | Notes |
|----------|-------|
| `EBAY_VERIFICATION_TOKEN` | Secret, 40 chars. Lives in `/home/ubuntu/realtrackapp/.env` (mode 600). The backend has `IGNORE_ENV_FILE=true`, so it must also be passed in the backend compose override as `EBAY_VERIFICATION_TOKEN: ${EBAY_VERIFICATION_TOKEN}`. Must match the token entered in the eBay portal. |
| `EBAY_ACCOUNT_DELETION_ENDPOINT` | Optional. Defaults to `https://app.omnicoreholding.com/api/ebay/account-deletion`. Must equal the portal URL byte for byte or the challenge fails. |
| `EBAY_CLIENT_ID` / `EBAY_CLIENT_SECRET` / `EBAY_ENVIRONMENT` | Existing; used to mint the application token for `getPublicKey`. |

### Queue and flag

- Table `ebay_account_deletion_requests` (migration
  `1792900000000-EbayAccountDeletionRequests`): notification id (unique),
  topic, schema version, event/publish dates, attempt count, `ebay_username`,
  `ebay_user_id`, `eias_token`, `status` (`pending` on insert), received /
  processed times, last error.
- Feature flag `ebay_account_deletion_erasure`, seeded **off** by
  `FeatureFlagModule`. `EbayAccountDeletionService.runPendingErasure()` checks
  it and currently does nothing else; nothing calls it on a schedule.

## Data map (prod, read-only survey 2026-12-06)

Where Omni Core stores eBay **buyer** identifiers or personal data:

| Table | Columns | Rows | Notes |
|-------|---------|------|-------|
| `orders` | `buyer_username`, `buyer_email`, `buyer_name`, `shipping_name`, `shipping_address_1`, `shipping_address_2`, `shipping_city`, `shipping_state`, `shipping_zip`, `shipping_country`, `tracking_number` | 1,729 (all `channel='ebay'`) | Username on every row, address on 1,728, email on none. Matched to a deletion by `buyer_username`. |
| `merge_backup_20261118_orders` | same as `orders` | 220 | Backup copy from the 2026-11-18 store merge. Holds the same personal data. |
| `fashion_market_order_lines` | `buyer_key` | 312 | 16-hex hash of seller + buyer username (`fashion-insights.mapper.ts` `buyerKey`). Pseudonymous but recomputable from the username, so still linkable. Ship country/state only, no names or addresses. |
| `channel_webhook_logs` | `payload` (jsonb) | 4 | Raw webhook bodies. None contain buyer fields today, but future eBay webhooks could. |
| `ebay_account_deletion_requests` | `ebay_username`, `ebay_user_id`, `eias_token` | new | The queue itself. |

Where it stores eBay **seller** identity (relevant if a connected seller closes their eBay account):

| Table | Columns | Rows |
|-------|---------|------|
| `connected_ebay_accounts` | `ebay_user_id`, `ebay_username`, `account_display_name`, `sellerpundit_account_name` | 30 |
| `stores` | `ebay_user_id`, `store_name` | 34 |
| `ebay_oauth_tokens` | encrypted access/refresh tokens | 30 |
| `merge_backup_20261118_connected_ebay_accounts`, `merge_backup_20261118_stores` | same identifiers | backups |

Checked and found clean: `order_items` (no buyer fields), `orders.channel_status_detail` (no buyer keys in any row), `motoark_*`, `sales_records`, `motors_feedback_logs` (empty), `primemotive_sale_receipts` (hash only).

Outside the database (not yet audited): CSV/JSON exports and backups under `/home/ubuntu` (order imports, the 3Dsellers baseline, ad-hoc `_backup` dumps), full `pg_dump` files, and container logs.

## Proposed erasure plan (awaiting approval)

Runs only with `ebay_account_deletion_erasure` on. It works one request at a time, in one transaction per request, and starts with a dry run that reports counts only.

1. **Match.** For each `pending` request, match `orders` with `channel='ebay'` on `lower(buyer_username) = lower(ebay_username)`. Since September 2025 eBay sends some US users' immutable user id in `username`, so also try `ebay_user_id`. Record the match count. Zero matches is a normal outcome.
2. **Anonymise orders, keeping financial records.** Set `buyer_username='deleted_ebay_user'` and `buyer_email`, `buyer_name`, `shipping_name`, `shipping_address_1`, `shipping_address_2`, `shipping_city`, `shipping_zip` and `tracking_number` to NULL. Keep order ids, amounts, fees, tax, dates, `shipping_state` and `shipping_country`, which tax and accounting need (eBay allows retention for "specific and demonstrable legal requirements"). The backup table `merge_backup_20261118_orders` was dropped on 2026-12-21, but its dump is kept in the backup-table archive ([BACKUP_TABLE_ARCHIVE_2026-12-21](BACKUP_TABLE_ARCHIVE_2026-12-21.md)): a matched buyer must also be removed from that dump, or the dump deleted if it is no longer needed (preferred).
3. **Unlink analytics.** NULL `fashion_market_order_lines.buyer_key` where it equals `buyerKey(seller_id, ebay_username)` for any seller.
4. **Webhook logs.** Delete `channel_webhook_logs` rows whose payload contains the username or user id.
5. **Connected seller (separate approval).** If `ebay_user_id` or `ebay_username` matches a `connected_ebay_accounts` row: delete its OAuth tokens, mark the account and store disconnected, and anonymise the identifiers. This stops publishing for that store, so it needs a human decision per case. Note that 12 of 14 active accounts store `unknown_<ts>` placeholders instead of the login, so matching there is unreliable.
6. **Close the request.** Set `status='completed'` and `processed_at`, and clear `ebay_username`, `ebay_user_id` and `eias_token` on the queue row. Keep notification id, dates and status as the audit trail. On error, set `status='failed'` and `last_error` (no personal data), and retry later.
7. **Backups.** The DB is irreversible only after older dumps age out. Document the dump retention period, or purge dumps older than it.

## Release record (2026-12-06)

- Switched 10:36 UTC, after the weekly `published-listings-sync` drained (owner's go-ahead: "Switch after the sync").
- Image = `FROM fashion-insights-24aca70e-20261206` + whole `dist/` of c180ddd8. Release dir
  `/home/ubuntu/realtrackapp-ebay-account-deletion-c180ddd8-20261206/` (`switch.sh`, `rollback.sh`, `check-live.sh`, RELEASE.md).
  Rollback tag `realtrackapp-backend:rollback-ebay-account-deletion-c180ddd8-20261206`.
- Its override sets `EBAY_VERIFICATION_TOKEN` and keeps `ANTHROPIC_API_KEY` / `FASHION_STUDIO_WEB_SEARCH`; the order-poll-1min override stays in the `-f` list.
  **Every later backend recreate must keep `EBAY_VERIFICATION_TOKEN`**, or eBay's challenge returns 503.
- Checks after the switch: container healthy; migration `1792900000000` ran on boot; both routes mapped;
  live GET through the public URL returned 200 `application/json` with the expected hash; unsigned POST returned 412;
  queue table empty; flag `ebay_account_deletion_erasure` off; order poll running.
- Remaining: the owner saves the endpoint URL and token in the eBay developer portal and sends eBay's test notification.
