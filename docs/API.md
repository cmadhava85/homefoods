# LocalMeals API (MVP-1)

Base: `http://127.0.0.1:4000`

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/health` | Liveness |
| POST | `/auth/otp/request` | Send OTP `{ mobile, role: CUSTOMER\|COOK\|ADMIN }` |
| POST | `/auth/otp/verify` | Verify OTP → `{ token, user }` |
| GET | `/auth/me` | Current session (Bearer) |
| POST | `/auth/logout` | End session |
| GET | `/kitchens?pin=` | LIVE kitchens (`sponsored` when `ads_enabled`) |
| GET | `/ads?pin=` | Active pin ads (empty when `ads_enabled` off) |
| GET | `/admin/ads` | Admin: list campaigns + `adsEnabled` |
| POST | `/admin/ads` | Admin: create/update campaign |
| PATCH | `/admin/ads/:id/status` | Admin: DRAFT/ACTIVE/PAUSED/ENDED |
| GET | `/cooks/:slug/ads` | Cook: boost campaigns (gated by flag in response) |
| POST | `/cooks/:slug/ads/boost` | Cook: request DRAFT kitchen boost (requires `ads_enabled`) |
| GET | `/kitchens/:slug/menu` | Today's menu |
| POST | `/orders` | Create order + payment link (optional `Idempotency-Key` header) |
| POST | `/orders/batch` | Multi-day cart, one payment (optional `Idempotency-Key`) |
| GET | `/me/orders` | Customer order history (Bearer CUSTOMER; `?limit=&offset=`) |
| GET | `/orders/:publicId` | Order detail (address/mobiles redacted unless owner/staff) |
| POST | `/orders/:publicId/cancel` | Before cut-off: cancel (unpaid) or **auto full refund** (paid). After cut-off if `PAID`: request cancel |
| POST | `/orders/:publicId/cancel-accept` | Cook: accept cancel → full refund |
| POST | `/orders/:publicId/cancel-decline` | Cook: decline → back to `PAID` |
| POST | `/orders/:publicId/refund` | Admin: `{ mode: FULL\|FOOD_ONLY, reason, liability?: COOK\|PLATFORM, ticketId? }` — Razorpay partial refund of that day-line (also allowed after DELIVERED). `liability` applies only to DELIVERED orders: COOK (default) = cook gets nothing for refunded food; PLATFORM = cook keeps food − commission + self-delivery fee. `PLATFORM` on an order that isn't DELIVERED → 409; those refunds always pay the cook nothing |
| GET | `/cooks/:slug/cancel-pending` | Cook desk cancel asks |
| POST | `/payments/mock-confirm` | Simulate UPI capture |
| POST | `/webhooks/payments` | Payment provider webhook |
| GET/POST | `/webhooks/whatsapp` | WA verify + inbound |
| POST | `/webhooks/logistics` | Partner shipment status (secret / HMAC) — [LOGISTICS.md](./LOGISTICS.md) |
| GET | `/cooks/:slug/manifest` | Cut-off manifest + orders (+ cook lunchCutoff) |
| GET | `/cooks/:slug/menu?date=&view=day\|week` | Cook desk menu (dated + weekly templates) |
| POST | `/cooks/:slug/menu` | Add plate `{ itemName, priceRupees, serviceDate?, weekly?, dayOfWeek?, imageUrl?, saveToLibrary? }` |
| GET | `/cooks/:slug/saved-plates?meal=` | Cook dish library for quick re-post |
| POST | `/cooks/:slug/saved-plates` | Save plate (fields or `{ fromMenuId }`) |
| POST | `/cooks/:slug/saved-plates/:id/post` | One-tap post saved plate to date / weekly |
| DELETE | `/cooks/:slug/saved-plates/:id` | Remove from library |
| POST | `/cooks/:slug/menu/photo` | Upload food photo (multipart) → `{ url }` |
| PATCH | `/cooks/:slug/menu/:id` | Update / show-hide / attach `imageUrl` |
| GET | `/uploads/:file` | Menu/concern photos (local disk or GCS proxy via `GCS_UPLOADS_BUCKET`) |
| GET | `/cooks/:slug/meal-settings` | Per-meal cut-off/ETA + `weekDiscount` + `pickup` |
| PATCH | `/cooks/:slug/meal-settings/:mealType` | Update cut-off / window / enabled for a meal |
| PATCH | `/cooks/:slug/week-discount` | Cook week cart % off food `{ percent 0–15, minDays }` |
| PATCH | `/cooks/:slug/pickup` | Cook pickup `{ pickupEnabled?, pickupLandmark? }` (landmark required when enabling) |
| GET | `/cooks/:slug/reviews` | Desk reviews + soft-launch summary |
| POST | `/cooks/:slug/reviews/:id/reply` | Cook reply (overwrite allowed) |
| POST | `/orders/:publicId/late-approve` | Cook: accept late → pay link |
| POST | `/cooks/:slug/pack` | COOKING → PACKED |
| POST | `/cooks/:slug/dispatch` | PACKED → DISPATCHED |
| POST | `/orders/:publicId/delivered` | → DELIVERED |
| POST | `/internal/cutoffs/LUNCH` | Freeze cooks at/past their cut-off (`force: true` skips clock) |
| POST | `/internal/settlements/eod` | Mock EOD payouts |
| POST | `/internal/ops/webhooks/retry` | Internal token or ADMIN: `{}` recovers up to ten due receipts; `{ webhookId }` explicitly replays an incomplete/dead-letter receipt (audited; 409 if busy/complete). Returns `{ ok, scanned, processed, failed }` |
| GET | `/admin/tickets` | Ticket inbox |
| GET | `/admin/tickets/:id` | Ticket detail |
| GET | `/admin/orders/:key` | Ops support: LM-… / checkoutId / trc_… / gatewayTxnId → order, payments, outbox, activity, Cloud Logging hint |
| GET | `/admin/cooks` | Cook list (incl. `commissionBps` override, null = default) |
| POST | `/admin/cooks/:id/commission` | Admin: `{ commissionBps: 0–1000 \| null }` per-cook override (new orders only) |
| GET | `/admin/pricing` | Admin: `{ platformFeePaise, cookCommissionBps, max…, updatedBy }` |
| PATCH | `/admin/pricing` | Admin: `{ platformFeePaise?, cookCommissionBps? }` — audited `PRICING_UPDATED`; new orders only |
| GET | `/meta/features` | Public flags + `pricing.platformFeePaise` (web cart reads the live fee) |
| GET | `/admin/analytics/turnover?period=week\|month\|year\|custom&from=&to=&cookId=` | Route/RBI turnover by cook (food GMV, fees, settlements) |
| POST | `/internal/ops/holds` | settlement_hold=true |
| POST | `/internal/ops/refunds` | Admin: `{ orderId, mode, reason }` (numeric id; prefer `/orders/:publicId/refund`) |
| POST | `/internal/ops/cooks/:id/pause` | is_active=false |
| GET | `/kitchens/:slug/catering` | MVP-3 party combos (404 unless `catering_enabled` + cook opted in) |
| POST | `/catering/bookings` | Customer: book combo `{ slug, comboId, plates, eventDate, eventTime, fulfillmentMode?, addressId?, note?, idempotencyKey? }` → advance link |
| GET | `/me/catering/bookings` | Customer: party bookings |
| GET | `/catering/bookings/:publicId` | Customer: one booking (CAT-…) |
| POST | `/catering/bookings/:publicId/pay` | Customer: link for the due phase (advance / balance) |
| POST | `/catering/bookings/:publicId/confirm` | Customer: re-verify open links with the gateway after redirect |
| POST | `/catering/bookings/:publicId/cancel` | Customer: free before advance, full refund until cut-off |
| GET | `/cooks/:slug/catering` | Cook desk: settings, combos, bookings (+ `platformEnabled`) |
| PATCH | `/cooks/:slug/catering/settings` | Cook: `{ enabled?, cutoffHours 48–72, dailyPlateCap }` |
| POST / PUT | `/cooks/:slug/catering/combos[/:id]` | Cook: create / replace combo (`isActive:false` hides) |
| POST | `/cooks/:slug/catering/bookings/:publicId/complete` | Cook: PAID → COMPLETED |
| POST | `/cooks/:slug/catering/bookings/:publicId/cancel` | Cook: cancel → full refund |
| GET | `/admin/catering/bookings?status=&limit=` | Admin: bookings + payment rows |
| POST | `/admin/catering/bookings/:publicId/cancel` | Admin: `{ reason, refundPaise? }` |
| POST | `/admin/catering/bookings/:publicId/manual-payment` | Admin: record due phase paid (cash / direct UPI) |
| POST | `/admin/catering/bookings/:publicId/cook-paid` | Admin: `{ utr }` after COMPLETED |
| POST | `/admin/catering/bookings/:publicId/retry-refund` | Admin: retry gateway refunds stuck in `REFUND_FAILED` (same amounts; never more) |
| POST | `/internal/catering/balance-reminders` | Scheduler: one WA balance reminder ≤ 48 h before event |

For `/orders` and `/orders/batch`, `Idempotency-Key` is scoped to the customer. Repeating
the same request with the same key replays the original checkout, including after payment;
reusing the key with a different request returns `409`. If link creation is still in flight,
the retry returns `503`; retry with the same key. A failed link-creation attempt stays bound
to its key, so use a new key to start a new checkout rather than risking a duplicate payment.

Dates must be real calendar dates in `YYYY-MM-DD` format. PINs must contain exactly six digits;
family payer invitations require a valid Indian mobile number. Catering manual payment and payout
references must contain at least 3 and 4 non-padding characters respectively.

`POST /orders/quote` and `POST /orders/batch/quote` take the same body as checkout and return
the server-calculated price (lines, discount, delivery, platform fee, convenience fee, credit,
amount to pay). They apply the same address, cut-off, stock and credit rules, but create,
reserve and charge nothing.

`POST /orders` and `POST /orders/batch` accept optional `expectedCreditPaise` and
`expectedChargePaise` from that quote. They never use more credit than confirmed and return
409 if the credit or the amount to pay would differ, including on an idempotent replay.
Clients that omit them retain the existing behavior.

## P2 growth features (each behind an Admin → Features flag, all off by default)

| Method | Path | Flag | Purpose |
|--------|------|------|---------|
| GET / PUT | `/me/repeat-plans` | `repeat_plans_enabled` | List / save weekly days for a kitchen and meal; quantity 1–10 |
| POST | `/me/repeat-plans/:id/pause` | `repeat_plans_enabled` | `{ pausedUntil }` (date or null to resume) |
| DELETE | `/me/repeat-plans/:id` | `repeat_plans_enabled` | Stop a plan |
| GET | `/me/repeat-plans/:id/cart` | `repeat_plans_enabled` | Next week's pre-filled cart for review — nothing is reserved or charged |
| POST | `/me/area-waitlist` (`/leave`) | `area_waitlist_enabled` | Ask (or stop asking) to be told when a PIN is served |
| GET | `/admin/area-waitlist` | — | Demand by PIN |
| GET | `/me/recommendations` | `recommendations_enabled` | Nearby kitchens not yet saved or ordered from |
| GET / POST | `/me/referral` (`/apply`) | `referrals_enabled` | Invite code; both sides get credit after the new customer's first delivered order |
| GET | `/me/loyalty` | `loyalty_enabled` | Delivered meals and progress to the next loyalty credit |

Customer endpoints return 404 while their flag is off. Referral and loyalty credit are granted on
the transition to `DELIVERED`, only while `wallet_credit_enabled` is also on, and use idempotent
credit keys so retries never pay twice. The multi-kitchen cart (`multi_kitchen_cart_enabled`) is
web-only: each kitchen still checks out through `/orders/batch/quote` and `/orders/batch`.

## WhatsApp inbound contract

**Local UI:** http://localhost:3000/wa (chat simulator). Real Meta WABA is stubbed until `MOCK_WHATSAPP=false` + secrets.

Mock body (local):

```json
{ "from": "+9198…", "text": "Menu" }
```

Response includes `replies[]` (mock outbound) so the simulator can show the bot.

**Order path**

1. `Menu` → kitchens + buttons (`csk-homemade-delights`, …)
2. `Order csk-homemade-delights` or tap `csk-homemade-delights` (optional `Order csk-homemade-delights 2` for item #)
3. `Pay` → payment URL + `gatewayTxnId`
4. Simulator: **Confirm mock pay** → `POST /payments/mock-confirm`

**Cook menu path** (from cook mobile)

1. `Add Sambar rice 80` / `Add Chicken biryani 120 nonveg` → today’s lunch plate  
2. Send image (or mock `{ imageBase64, mimeType }` / `{ imageUrl: "/uploads/…" }`) to attach photo, or `Skip`  
3. `My menu` → list today’s plates  

Meta Cloud API envelopes process **all** `entry[].changes[].value.messages[]` (including
`type: image`) and delivery `statuses[]`. Failed delivery callbacks are recorded and alert
ops; accepting a send is not proof of delivery.

Both WhatsApp and payment webhooks verify signatures before durably storing the exact payload.
Business updates, notification outbox records and receipt completion commit together. A 200
`{ ok: true, queued: true }` means the receipt is durable and processing is pending, not that
the order is already paid. Completed redelivery returns the saved result with `duplicate: true`.
Receipt storage failures and immediate processing failures return non-2xx. The worker retries
stored failures/crashed claims even if the provider already received a successful response.
Real bot replies are delivered asynchronously through the outbox; only mock responses contain
the simulator's synchronous `replies[]`. See [RUNBOOK.md](./RUNBOOK.md#durable-processing-and-recovery)
for deployment, retry and dead-letter procedures.

Verify challenge: `GET /webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=…&hub.challenge=…`
