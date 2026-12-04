# Cook kitchen promotion ("Promote my kitchen")

Product spec and implementation plan for paid cook promotions. It extends the
dark-launched ads scaffold. `ads_enabled` stays **OFF** until the readiness
criteria and the stage gates below are met.

> **First version:** one sponsored kitchen per PIN code and meal period per day,
> generated from the cook's existing profile and menu, approved by an admin,
> clearly labelled, measured, and switchable off at once. Start platform-funded;
> charge only when cooks see enough value to pay and renew.

## 1. Principles

- **Discovery must stay useful without payment.** Cooks must never feel they
  have to pay to be found.
- **Traffic before pricing.** A promotion is worth paying for only when enough
  relevant customers browse the area. Measure the funnel before charging.
- **Promotion, not an ad platform.** Cook-facing language is "Promote my
  kitchen", not impressions, CTR or campaigns.
- **Sponsored ≠ recommended.** Paying never implies a better rating, quality,
  or an official endorsement.
- **Honest outcomes.** Orders are not guaranteed. Reported orders are "linked",
  not proof of extra sales.
- **Flat, time-bound price.** Never a percentage of food sales; separate from
  the cook commission ([PRODUCT_DECISIONS.md](./PRODUCT_DECISIONS.md)).

## 2. Current implementation and gaps

Scaffold in repo (all behind `ads_enabled`, default OFF):

- `ad_campaigns` table: `KITCHEN_BOOST` / `EXTERNAL`, PIN code, status
  (`DRAFT | ACTIVE | PAUSED | ENDED`), priority, optional start/end timestamps.
- Cook desk "Request boost" creates a `DRAFT` with a title and 1–30 days.
- Admin → Ads creates campaigns and changes their status.
- Discover marks boosted kitchens **Sponsored** (Tamil: "விளம்பரம்") and shows
  an external sponsor strip.

Gaps found in the current code — fix before any pilot, including a free one:

| # | Gap | Where | Required behaviour |
|---|---|---|---|
| G1 | Every active boost sorts to the top — no limit | `listKitchens` in `services/orders.ts` | At most **one** sponsored kitchen per PIN code + meal + day |
| G2 | Boosts sort above open kitchens, so a **closed or sold-out** kitchen can sit at the top as Sponsored | `listKitchens` sort | Serve only when the kitchen is open for the meal and has a current menu; otherwise show no sponsored tile |
| G3 | No meal period on campaigns; Discover is lunch-only | `ad_campaigns` schema | Campaign targets one meal period; eligibility uses that meal's schedule |
| G4 | Cook request starts its clock at submission, so days elapse during review | `requestCookKitchenBoost` in `services/ads.ts` | Cook books specific future service dates; nothing elapses before approval and payment |
| G5 | Admin can activate without payment or a LIVE check | `adminSetAdCampaignStatus` in `services/ads.ts` | Separate review, payment and serving states; serve only when approved, paid (or platform-funded) and eligible |
| G6 | No view/click/order measurement | — | Deduplicated daily counts per campaign |
| G7 | Tamil label not reviewed by a native speaker | `discover.sponsored` | Reviewed EN/TA labels before launch |

## 3. What the cook buys

### Product: sponsored days

The cook books **sponsored days**: one PIN code, one meal period, specific
service dates. Each PIN + meal + date has exactly **one** sponsored slot, booked
like a calendar.

- **Exclusive, not shared.** On a booked day the cook's kitchen is the only
  sponsored kitchen for that PIN and meal. No rotation, no overselling.
- The slot is the kitchen's own discovery tile, moved to the top position and
  labelled **Sponsored**. The kitchen is not listed twice.
- Days already booked by another cook show as unavailable when booking.
- Times use India time (IST). A "day" is the service date for that meal.

Package text shown before checkout (example):

> **Neighbourhood promotion — 3 lunch days (5, 6, 8 Dec)**
> On these days your kitchen appears first, labelled Sponsored, to customers
> browsing lunch in 600119. It is shown only while your kitchen is open and
> taking lunch orders. Orders are not guaranteed.

Rotation or a home-page carousel is a later option only if demand outgrows one
slot per day (see §9 Phase 4).

### Served-day rule (pauses, sell-outs, closures)

A booked day counts as **served** only if the sponsored tile was eligible for
most of the ordering window (proposed: at least 50% of the time between the
slot opening and the meal cut-off).

| Situation | Policy |
|---|---|
| Rejected before payment | Nothing is charged |
| Cook cancels before the first booked day | Full refund (platform-funded: just cancelled) |
| Cook cancels after it starts | Unserved future days refunded as credit |
| Kitchen closed, intake paused, or sold out on a booked day | Day not served → **automatic make-good**: next free day for the same PIN and meal, within 14 days |
| Platform outage or kill switch on a booked day | Day not served → make-good day, or credit if the cook prefers |
| Make-good not possible within 14 days | Credit for unserved days; cash refund on request |
| Kitchen loses LIVE / FSSAI status | Campaign suspended; unserved days refunded |

Never silently swap the PIN, meal or dish. Meaningful changes need the cook's
agreement.

### Pricing (hypotheses, not a rate card)

Rough cook economics: about ₹20 profit per extra plate, so ₹99 needs about five
**extra** orders to break even. Prices are unproven until pilot data exists.

| Stage | Offer | Learning goal |
|---|---|---|
| 1. Free pilot | Platform-funded sponsored days for 3–5 eligible cooks in one PIN, still labelled Sponsored | Does serving work? Do customers interact? |
| 2. Price conversations | Show each cook their own pilot results with proposed prices | Would they pay, and what do they expect? |
| 3. Paid pilot | e.g. ₹35–₹40 per sponsored day, or ₹99 for 3 days; ₹249–₹299 for 7 days | Will cooks buy **and renew**? |
| 4. Refine | Adjust price, bundle sizes, meal pricing (lunch vs breakfast/dinner) | Sustainable, fair pricing |

Confirm GST, invoicing, refunds and payment-provider terms with an accountant
and Razorpay before charging. Do not hard-code tax assumptions.

## 4. Cook experience

Cook desk → **Promote my kitchen**:

1. **Choose when** — meal period, PIN code (the kitchen's served area), and
   dates from a calendar showing free and taken days.
2. **Preview your card** — generated from the existing profile and menu:
   kitchen name, real meal photo (if any), next dish and price, cut-off, and the
   **Sponsored** label. Mobile and desktop previews. **No custom posters** in
   the first version.
3. **Review the offer** — dates, area, meal, total price including charges,
   what "sponsored" means, the served-day rule, and **"Orders are not
   guaranteed."**
4. **Submit for approval** — days are held for 48 hours while waiting.
5. **Pay after approval** — payment link (paid stage only). Days are confirmed
   only after verified payment.
6. **See results** — plain-language summary.

Plain-language status: *Waiting for approval → Changes needed → Approved, pay
to confirm → Confirmed → Running today → Finished*, plus *Not approved*,
*Payment failed*, *Cancelled*.

## 5. Admin experience

Admin → Ads:

- Queue of submitted promotions with the generated card preview and kitchen
  eligibility (LIVE, FSSAI, current menu, served PIN).
- Approve, request changes (reason shown to the cook), or reject.
- Create platform-funded promotions directly (pilot) — marked
  `PLATFORM_FUNDED`, never recorded as fake payments.
- Calendar per PIN + meal showing booked, served and unserved days.
- Pause or end immediately; refund or credit unserved days.
- Every action written to `admin_action_log`.

## 6. Customer experience

- One **Sponsored** tile at the top of the kitchen list, then organic kitchens
  in their normal order.
- The tile looks like a normal kitchen tile plus the label. It never shows
  "Top rated", "Recommended" or similar unless that is organically true and
  independently shown.
- No sponsored tile when nobody is booked or the booked kitchen is not eligible.
- WhatsApp kitchen list: same rule (one "Sponsored" row) — later phase.
- Reviewed English and Tamil labels. Implementation reviewed against ASCI
  guidance on distinguishing promotional content.

## 7. Eligibility — checked at display time

Availability changes after approval, so eligibility is checked **every time
discovery is built**, not only at booking. The sponsored kitchen for a request
is the one booked for that PIN + meal + service date, **if**:

- `ads_enabled` is ON;
- the booking is confirmed (paid or platform-funded) and not paused;
- the kitchen is LIVE, active, has FSSAI, and serves the PIN;
- the meal is enabled and ordering is open (before cut-off, intake not paused);
- the kitchen has at least one available plate for that date and meal.

Otherwise there is no sponsored tile, and the day may become unserved (§3).

## 8. Measurement

Cook view (simple):

> **Your promotion: 3 lunch days**
> Customers who saw your card: 120
> Kitchen visits from your card: 8
> Paid orders linked to those visits: 2
> Promotion cost: ₹99
> Linked orders may include customers who would have ordered anyway. Orders are
> not guaranteed.

Definitions (shown under "Details"):

- **View:** sponsored tile at least 50% visible for 1 second; counted once per
  visitor per tile per day.
- **Kitchen visit:** a click from the sponsored tile to the kitchen page;
  counted once per visitor per day.
- **Linked order:** a paid order at the promoted kitchen within **7 days** of
  that visitor's most recent sponsored click on it. Cancelled or refunded orders
  are removed. Logged-in account or same browser only; no cross-device matching.
- **Linked sales:** food value of linked orders — not the cook's profit.
- Reports use IST and may lag by up to an hour.

Evaluation: compare each cook's sponsored days with similar unsponsored days of
their own. Results from a small pilot are noisy; randomized tests only once
volume allows.

Privacy: store anonymous visitor tokens and daily aggregates only; no
behavioural profiles. Retention follows [DATA_RETENTION.md](./DATA_RETENTION.md).

## 9. Implementation plan

Stage gates: Phase 0 → Phase 1 → Phase 2 (free pilot) → Phase 3 (paid pilot).
Every phase ships behind `ads_enabled`; paid flows are additionally behind a new
`ads_paid_enabled` flag (default OFF).

### Phase 0 — readiness (ops, minimal code)

- Pick one PIN with ≥ 5 reliable LIVE kitchens and repeat customers.
- Measure the organic funnel for 2–4 weeks: Discover visitors per PIN and meal,
  kitchen-page opens, paid orders, repeat customers. The view/click events from
  Phase 2 can ship early to collect this.
- Assign an owner for promotion review and cook support.
- Finalise served-day, cancellation and refund rules; native review of the
  Tamil label.

### Phase 1 — correct serving (fixes G1–G3, G7)

| Area | Work |
|---|---|
| DB (next migration, e.g. `0046_ad_slots`) | Add `meal_type` to `ad_campaigns`. New `ad_slot_days` (`campaign_id`, `pin_code`, `meal_type`, `service_date`, `state` HELD / CONFIRMED / SERVED / UNSERVED / CANCELLED, `eligible_seconds`) with a **partial unique index** on (`pin_code`, `meal_type`, `service_date`) for HELD / CONFIRMED / SERVED rows, so the database prevents double booking |
| Domain | `selectSponsoredKitchen(pin, meal, serviceDate, kitchens)` — pure function applying §7; unit tested |
| API | `listKitchens`: replace "all boosts first" with at most one eligible sponsored kitchen at the top; organic order unchanged |
| Web | Discover keeps the tile design; drop the assumption that several kitchens can be sponsored |
| i18n | Reviewed `discover.sponsored` EN/TA |
| Tests | Two boosts in a PIN → one sponsored; closed / sold-out / paused / wrong-meal kitchen → none; `ads_enabled` OFF → none |

### Phase 2 — platform-funded pilot (fixes G4–G6 for admin-created promotions)

| Area | Work |
|---|---|
| DB | Split state on `ad_campaigns`: `review_status` (SUBMITTED / CHANGES_REQUESTED / APPROVED / REJECTED), `funding` (PLATFORM_FUNDED / PAID), `payment_status` (NOT_REQUIRED / PENDING / PAID / FAILED / REFUNDED), `price_paise`; keep `status` for serving only (ACTIVE / PAUSED / ENDED). Data migration maps existing rows |
| DB | `ad_daily_stats` (`campaign_id`, `service_date`, `views`, `clicks`) plus a short-lived dedupe table keyed by visitor token + tile + day |
| API | Admin: create a platform-funded promotion for specific dates, slot calendar per PIN + meal, pause/end, audit log. Public: `POST /ads/events` (view/click; rate-limited, deduplicated) |
| Worker | Job after each meal cut-off: mark days SERVED / UNSERVED from `eligible_seconds`; auto-book a make-good day when one is free |
| Web | Discover: IntersectionObserver view (≥ 50% for 1 s) and click events; the sponsored link carries a campaign reference so orders can be linked |
| Orders | Record `ad_campaign_id` on orders placed within the attribution window; exclude cancelled/refunded orders from reports |
| Admin UI | Campaign list, slot calendar, served/unserved days, results |
| Exit criteria | Serving correct for 2+ weeks; views, clicks and linked orders reconcile between the admin report and raw orders; no customer complaints about sponsored content |

### Phase 3 — cook self-service and paid pilot (`ads_paid_enabled`)

| Area | Work |
|---|---|
| Cook API | `GET /cooks/:slug/promotions/availability` (free/taken days), `POST /cooks/:slug/promotions` (holds days 48 h), `GET /cooks/:slug/promotions`, `POST /cooks/:slug/promotions/:id/cancel`. Replaces `POST /cooks/:slug/ads/boost` |
| Pricing | Admin-set price per sponsored day and bundles (Admin → Features → Pricing, alongside the platform fee); price snapshotted on the campaign, like order fees |
| Payment | On approval, create a Razorpay Payment Link with an `AD-<id>` reference. Route `AD-` events in `handlePaymentWebhook` (same pattern as catering). Idempotent: one capture confirms the held days once; replays are no-ops; the amount must match the snapshot; payment after the hold expires is refunded automatically |
| Refunds | Cancellation and unserved-day refunds through the existing refund adapter, or promotion credit |
| Cook UI | Promote my kitchen: calendar → generated card preview → offer review → submit → pay → results |
| Notifications | WhatsApp via outbox: approved with pay link, changes requested, confirmed, running today, finished with summary, renewal reminder |
| Tests | Duplicate/replayed webhooks, wrong amount, payment after expiry, double-booking race, cancellation refunds, sold-out make-good, kill switch mid-day |
| Exit criteria | Cooks buy **and renew** after seeing results; support load is manageable |

### Phase 4 — later, only with evidence

- WhatsApp "Sponsored" row in the kitchen list.
- Breakfast/dinner discovery and promotion once Discover supports those meals.
- Shared slots with fair rotation, or a home spotlight, if one slot per day
  regularly sells out.
- Optional custom creatives with review and safe uploads.
- Pay-per-result pricing only with reliable attribution, caps, and separation
  from food commission.
- Follower broadcasts only with opt-in consent and unsubscribe handling.

## 10. Launch checklist

- [ ] Phase 0 funnel numbers show enough traffic in the pilot PIN.
- [ ] Turning `ads_enabled` OFF removes every sponsored tile immediately.
- [ ] At most one sponsored kitchen per PIN + meal + day; the database rejects
      double bookings.
- [ ] Closed, sold-out, paused, inactive or out-of-area kitchens are never
      shown as Sponsored.
- [ ] A cook sees only their own promotions; admin actions are audited.
- [ ] No paid promotion serves before verified payment; webhook replays cannot
      confirm or charge twice.
- [ ] Unserved days get a make-good day or credit automatically.
- [ ] Cook and admin reports match for the same campaign and dates.
- [ ] Package text says "Orders are not guaranteed"; labels reviewed in EN/TA.
- [ ] Tax, invoicing and refund terms confirmed before the paid pilot.

## Related

- Monetization rules: [PRODUCT_DECISIONS.md](./PRODUCT_DECISIONS.md)
- Roadmap entry: [ROADMAP.md](./ROADMAP.md#ads--kitchen-boosts-scaffolded-off)
- Ad service: [`apps/api/src/services/ads.ts`](../apps/api/src/services/ads.ts)
- Discovery sort: `listKitchens` in [`apps/api/src/services/orders.ts`](../apps/api/src/services/orders.ts)
- Payment webhooks: [`apps/api/src/services/paymentWebhooks.ts`](../apps/api/src/services/paymentWebhooks.ts)
- Discover UI: [`apps/web/src/app/discover/DiscoverClient.tsx`](../apps/web/src/app/discover/DiscoverClient.tsx)
- Admin UI: [`apps/web/src/app/admin/page.tsx`](../apps/web/src/app/admin/page.tsx)
