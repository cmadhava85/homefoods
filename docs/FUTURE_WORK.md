# Future work — items not done in the Dec 2026 gap fixes

Last updated: 2026-12-04. This picks up after the gap analysis and fixes of 1–4 Dec 2026 (area search, multi-meal, cook desk, ops tools). Everything listed here was **deliberately left out**. Each entry says why, where to start in the code, what to watch out for, and how to know it's done.

Related: [RELEASE_TOGGLES.md](./RELEASE_TOGGLES.md) (built features waiting to be switched on), [PENDING.md](./PENDING.md) (launch / vendor items), [ROADMAP.md](./ROADMAP.md), [COOK_ADVERTISING.md](./COOK_ADVERTISING.md), [RUNBOOK.md](./RUNBOOK.md).

---

## 0. Before the next deploy (ops, not code)

These ship with the code already written. Without them the new features don't work in staging/prod.

| Step | How | Check |
|------|-----|-------|
| Apply migrations `0046`–`0051` | Normal deploy (`localmeals-migrate` job). Adds `localities`, cook served areas / leave, address soft delete, `orders.delivery_note`, `cook_capacity_overrides`. | API boots (schema gate passes) |
| Load the area directory | [RUNBOOK → Area directory](./RUNBOOK.md#area-directory-kitchen-search-by-area-name--location). Needs a free `DATA_GOV_IN_API_KEY` (data.gov.in → My Account), or run with `--csv` using the India Post CSV. Default is Tamil Nadu only. | `GET /areas?q=medavakkam` returns 600100 |
| Add missing neighbourhood names | Admin → Cooks → **Add an area name** (e.g. Nanmangalam → 600129; India Post lists it as Kovilambakkam) | `GET /areas?q=nanmangalam` finds it |
| Set env vars | `ADMIN_SCOPES` (ops roles; unlisted admins stay OWNER), `SUPPORT_PHONE`, `SUPPORT_HOURS` (WhatsApp Help). See `.env.example`. | WhatsApp **Help** shows the number |

---

## 1. SMS backup for messages (gap 4.2)

**Status:** not built — decision on 3 Dec 2026: WhatsApp only.
**Why it matters:** customers who block or never opened WhatsApp miss OTPs and order updates. OTP is WhatsApp-only too (`WHATSAPP_OTP_TEMPLATE_NAME`, `apps/api/src/services/auth.ts`).

**Where to start**
- Add an `SmsProvider` adapter next to `packages/adapters/src/whatsapp.ts` (MSG91 / Gupshup / Twilio). Indian SMS needs **DLT registration** (entity ID, sender ID and a template ID for each message) before any send works.
- OTP: fall back to SMS when the WhatsApp send fails or the user taps "Send by SMS".
- Order updates: in the worker (`apps/worker/src/drainOutbox.ts`), send SMS only for important events (paid, cancelled/refunded, delayed, logistics exception) after WhatsApp reports `failed`. `whatsapp_outbound_attempts` (migration 0044) already records failures.

**Watch out:** cost per SMS; DLT template text must match exactly; don't double-send when WhatsApp is only slow.
**Done when:** a number without WhatsApp can sign in and gets a paid / refund SMS; a feature flag can turn it off.

---

## 2. Tip for the cook (part of gap 3.5)

**Status:** the delivery note shipped; tips did not.
**Where to start:** add `orders.tip_paise` (migration). Add `tipPaise` to `CheckoutPayInput` (`apps/api/src/plugins/customerRoutes.contract.ts`) and include it in the charge in `apps/api/src/services/orders.ts` (quote + create + batch). Pay it to the cook in full in `packages/domain/src/money.ts` (no commission, like `cookDeliveryPayoutPaise`). Add a picker in `KitchenBrowse.tsx` near the delivery note.
**Watch out:** refunds — decide whether a tip is refunded with the food (likely yes) and update the refund maths and clawbacks; settlement and earnings CSV columns; GST treatment (ask the accountant).
**Done when:** tip shows on the bill, the cook's earnings statement and settlement; a refund returns it.

---

## 3. One payment across several kitchens (gap 3.4)

**Status:** roadmap item. With `multi_kitchen_cart_enabled`, each kitchen still checks out and pays separately (`apps/web/src/app/cart/page.tsx`).
**Where to start:** a "group checkout" that creates one payment for several `checkoutId`s. Every order already settles per cook per day (`apps/api/src/services/settlement.ts`), so mainly the payment link and its webhook must map to many checkouts.
**Watch out:** one kitchen failing a cut-off or capacity check after payment (needs a partial-refund path); cancellations and refunds per kitchen; idempotency keys (`0043_checkout_idempotency_fingerprint`).
**Done when:** two kitchens, one UPI payment, both orders PAID; cancelling one refunds only its share.

---

## 4. Ads — remaining phases (section 8 of the gap analysis)

**Done in Dec 2026 (Phase 1, partly):** at most **one sponsored kitchen per search**, and only a kitchen taking orders **today or tomorrow** (not paused, not on leave). Code: `listKitchens` in `apps/api/src/services/orders.ts`, `activeBoostCookIdsByPriority` in `services/ads.ts`. Test: `apps/api/src/adsSafeguards.test.ts`.

**Still to do — follow the phases in [COOK_ADVERTISING.md §9](./COOK_ADVERTISING.md):**
- **Phase 1 remainder:** meal targeting and per-day booking. `ad_campaigns` has no meal or date column yet, so a boost applies to every meal and day inside `startsAt`/`endsAt`. Also hide the boost when the boosted dish is sold out.
- **Phase 2:** platform-funded pilot — log views, clicks and orders linked to each sponsored slot (new events table; avoid personal data), track the days actually served, and add an admin report.
- **Phase 3:** cook self-booking calendar, payment link, approval, refunds / make-goods when a booked day isn't served (`ads_paid_enabled`).

**Keep `ads_enabled` OFF** until the pilot PIN has steady supply (ROADMAP).

---

## 5. IVR / phone ordering

**Status:** stub only (`packages/adapters/src/ivr.ts`); vendor (Exotel / Twilio) not chosen.
**Where to start:** vendor webhook → reuse the WhatsApp flow's services (`apps/api/src/wa/`: area lookup, menu, order, pay link by SMS/WhatsApp). Tamil voice prompts.
**Done when:** a caller picks area → kitchen → dish with the keypad and receives a payment link.

---

## 6. Cook self-service mobile / kitchen name change (gap 5.4 follow-up)

**Status:** ops do it (Admin → Cooks → **Correct details**). The old number is signed out and both numbers get a WhatsApp. Cooks ask through **Help**.
**Next step (optional):** a cook-desk request form that sends an OTP to the **new** number, then puts the change in an ops approval queue. Reuse `adminUpdateCookProfile` (`apps/api/src/services/cookApply.ts`) for the actual change, so sign-out, uniqueness check and audit stay in one place.
**Watch out:** account takeover — never apply a change without ops approval or proof of both numbers.

---

## 7. Delivery partner follow-ups (gap 4.3 follow-up)

**Done:** when a rider booking fails (`LOGISTICS_EXCEPTION`), the cook taps **Rider failed — I'll deliver** (`POST /orders/:publicId/cook-delivers`). The partner booking is cancelled, and EOD pays the delivery fee to the cook (`cookDeliveryPayoutPaise`).
**Not done:**
- **Re-book another rider / provider** automatically. The state machine has no `LOGISTICS_EXCEPTION → ASSIGNING_RIDER` edge (`packages/domain/src/orderState.ts`); adding one needs care so two shipments can't both be live (`reconcilePartnerShipments` in `services/partnerLogistics.ts`).
- **Customer choice** ("wait for a new rider" / "cancel and refund") from the WhatsApp delay message.
- **Partner cancellation charges** are not recorded anywhere — check the partner dashboard by hand for now.

---

## 8. Payments — second provider (gap 4.5 follow-up)

**Done:** a failed payment's **Retry** rebuilds the same dish in the cart, so a fresh checkout makes a new link. No order-state change was needed (`kitchenOrderHref({ retry })`, `parseRetryParams` in `apps/web/src/lib/kitchenHref.ts`).
**Not done:** a fallback payment provider. `getPaymentProvider()` (`packages/adapters/src/payments.ts`) chooses only Mock or Razorpay. A second provider needs its own webhook route, signature check, reconciliation job and refund API, and settlement must record which provider took the money.

---

## 9. Smaller follow-ups noticed along the way

| Item | Note |
|------|------|
| Push notifications for cooks | The desk polls every 60 s with a banner and chime (`CookNewOrderAlert.tsx`). Web push or app notifications would reach a closed tab. |
| Tamil dish dictionary | `suggestTamilDishName` (`packages/domain/src/dishNames.ts`) knows about 100 common words and returns nothing unless every word is known. Grow the list from real menus. |
| Cook bank details verification | Bank details are now structured and format-checked (IFSC, account number), but there's no penny-drop or name match. Do it with RazorpayX / Route onboarding ([PAYOUTS.md](./PAYOUTS.md)). |
| Area directory refresh | Re-run the importer every few months. Review cook- and admin-added names (`localities.source IN ('COOK','ADMIN')`) for typos. |
| `docs/PENDING.md` ads line | Still says ads are "built behind a flag". Only campaigns, the one-slot rule and the open-kitchen rule exist; see §4. |
| Recurring charges, live rider map, native apps | Unchanged roadmap items ([ROADMAP.md](./ROADMAP.md) "Explicitly later"). |
