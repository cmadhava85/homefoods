# Release toggles — launching the Dec 2026 upgrades one at a time

Last updated: 2026-12-04.

Every customer- and cook-facing upgrade from the Dec 2026 gap fixes ships **switched OFF**. Turn each on in **Admin → Features** only after testing it in staging, then announce it. Turning one off again hides it right away. No deploy is needed; servers pick up the change within a few seconds and browsers within a minute.

Not toggled (always on): bug fixes, internal ops tools and data checks — see [§4](#4-always-on-not-toggled).

Related: [RUNBOOK §8 kill switches](./RUNBOOK.md#8-feature-flag-kill-switches), [FUTURE_WORK.md](./FUTURE_WORK.md), [PENDING.md](./PENDING.md).

---

## 1. Suggested release order

Lowest risk and widest benefit first. Leave a few days between waves to watch support tickets.

| Wave | Toggles | Why this order |
|------|---------|----------------|
| 1 — find kitchens more easily | `area_name_search_enabled`, `discover_filters_enabled`, `delivery_note_enabled` | Read-only search plus an optional note. No change to money. **Load the area directory first** ([RUNBOOK](./RUNBOOK.md#area-directory-kitchen-search-by-area-name--location)). |
| 2 — cook desk helpers | `cook_new_order_alerts_enabled`, `cook_print_sheet_enabled`, `tamil_dish_suggest_enabled`, `cook_earnings_enabled` | Only cooks see these. No change for customers. |
| 3 — cook planning | `cook_leave_enabled`, `cook_capacity_plan_enabled` | These change when customers can order — brief cooks first. |
| 4 — reach | `location_search_enabled`, `cook_service_areas_enabled`, `discover_meal_switch_enabled` | More kitchens appear for more customers. Needs cook GPS and served areas filled in, and breakfast/dinner cooks LIVE. |
| 5 — self-service | `address_edit_enabled`, `pay_again_enabled`, `cook_payout_self_service_enabled`, `wa_tamil_commands_enabled` | Changes to accounts and payments, and wider WhatsApp language — release after the earlier waves are stable. |

---

## 1a. Solo-kitchen launch (`SOLO_KITCHEN_SLUG` set)

Production currently runs as one kitchen (CSK). The website sends home and Discover straight to that kitchen, cook enrollment is closed, and the API lists only that kitchen. WhatsApp always offers its menu without asking for an area; the address is checked at checkout, as on the web.

| Useful now (solo) | No visible effect until multi-kitchen |
|-------------------|----------------------------------------|
| `delivery_note_enabled`, `address_edit_enabled`, `pay_again_enabled` | `discover_meal_switch_enabled`, `discover_filters_enabled` (Discover is skipped) |
| All cook-desk toggles (leave, plate limits, earnings, payout, alerts, print, Tamil names) | `location_search_enabled` on home / Discover (the GPS → PIN fill in address forms still works) |
| `area_name_search_enabled` — address forms and WhatsApp “Area …” only | `cook_service_areas_enabled` listing (everyone already sees the kitchen); it still sets the flat fee for served areas beyond 5 km and the “also delivers to” note |
| `wa_tamil_commands_enabled` | Existing flags: recommendations, area waitlist, multi-kitchen cart, ads |

For the solo phase, the most useful waves are **1** (delivery note), **2–3** (cook desk) and **5** (self-service).

## 2. Toggle reference

For each toggle: what users see, what must be true before switching it on, what to test in staging, and a one-line announcement.

### Customers

#### `area_name_search_enabled` — Search by area name
- **What changes:** home, Discover, checkout / account address forms, cook enrollment and WhatsApp accept an area name in English or Tamil (e.g. *Nanmangalam* / *நன்மங்கலம்*) with suggestions. **Off:** 6-digit PIN only, and the WhatsApp prompt asks for a PIN.
- **Before:** area directory loaded in this environment. Missing neighbourhoods added (Admin → Cooks → *Add an area name*).
- **Test:** type a partial name, a Tamil name and a misspelling; pick a suggestion; checkout address form; WhatsApp `Area Medavakkam`.
- **Announce:** “Don't know your PIN? Just type your area name — in English or Tamil.” / “PIN தெரியவில்லையா? உங்கள் பகுதியின் பெயரைத் தட்டச்சு செய்தால் போதும்.”

#### `location_search_enabled` — Near-me search
- **What changes:** “Use my location” on home / Discover, kitchens within 5 km with distance, “nearest” sort, GPS fills the PIN in address forms, WhatsApp 📎 → Location. Recommendations follow the place being browsed. **Off:** these buttons are hidden, and the API refuses lat/lng searches.
- **Before:** most LIVE cooks have saved their kitchen location (cook desk → *Kitchen location*).
- **Test:** allow and deny the browser location prompt; WhatsApp shared location inside and outside the served area.
- **Announce:** “Find home cooks near you with one tap.”

#### `cook_service_areas_enabled` — Cook served areas
- **What changes:** cooks list other areas they deliver to. Customers there see the kitchen, and the kitchen page shows “also delivers to …”. Served areas beyond 5 km pay the cook's flat fee. **Off:** a kitchen is listed only in its own PIN (or by distance); the served-areas field is hidden.
- **Before:** cooks briefed; their served areas checked in Admin → Cooks.
- **Test:** add served areas on the desk; search from a served PIN; checkout from a served PIN beyond 5 km with distance limits on.
- **Announce (to cooks):** “Deliver to nearby areas too — list them once, customers there will find you.”

#### `discover_meal_switch_enabled` — Breakfast / dinner on Discover
- **What changes:** Breakfast / Lunch / Dinner switch on Discover. **Off:** Discover lists lunch only (kitchen pages already show every meal).
- **Before:** at least a few breakfast or dinner kitchens LIVE in the pilot PINs.
- **Announce:** “Now serving breakfast and dinner — not just lunch.”

#### `discover_filters_enabled` — Discover filters & sort
- **What changes:** veg only, open now, pickup chips; sort by price, rating, nearest.
- **Announce:** “Filter for pure-veg kitchens and sort by price or rating.”

#### `delivery_note_enabled` — Delivery note at checkout
- **What changes:** optional “landmark, gate or floor” note at checkout; the cook sees it on the desk and print sheet. **Off:** the field is hidden and the API ignores any note it receives.
- **Announce:** “Tell your cook the landmark or gate — fewer missed deliveries.”

#### `address_edit_enabled` — Edit / remove saved addresses
- **What changes:** Edit and Remove buttons on Account. An address used by an active order can't be removed; one used only by past orders is hidden, not deleted.
- **Test:** remove an address used by an open order (refused), and one used by a delivered order (removed from the list).

#### `pay_again_enabled` — Pay again after a failed payment
- **What changes:** My orders → *Retry* on a failed payment opens the kitchen with the same dish and date already in the cart, for a fresh checkout. **Off:** Retry reopens the old payment page.
- **Test:** fail a mock payment, tap Retry, pay; also try after the cut-off has passed (shows “can't be ordered for that day”).

### Cooks

#### `cook_leave_enabled` — Leave / holidays
- **What changes:** cook desk date range with no new orders; customers see “on leave until …”.
- **Before:** tell cooks that orders already placed during the leave still need cooking or cancelling.

#### `cook_capacity_plan_enabled` — Per-day plate limits
- **What changes:** cook desk table for the next 7 days to change a day's limit or cap one meal. (Trimming *today's* remaining plates already works without this.)
- **Test:** cap lunch tomorrow at the plates already booked, then try to order (“Lunch is full for this day”).

#### `cook_earnings_enabled` — Earnings statement
- **What changes:** cook desk daily earnings (food → fees → clawbacks → net → paid → due) with CSV.
- **Before:** spot-check one cook's totals against Admin → Payouts.

#### `cook_payout_self_service_enabled` — Cook updates payout details
- **What changes:** cooks edit their own UPI / bank account. Every change is audited and the cook gets a WhatsApp alert. **Off:** ops change payout details.
- **Before:** ops agree how to verify a change before the next payout (call the cook on the registered number).

#### `cook_new_order_alerts_enabled` — Desk new-order alert
- **What changes:** banner, soft chime and a count in the tab title when new orders arrive (checked every minute).

#### `cook_print_sheet_enabled` — Printable kitchen sheet
- **What changes:** “Print list” on the run dock: dish totals plus one packing label per order (with delivery note).

#### `tamil_dish_suggest_enabled` — Tamil dish-name suggestions
- **What changes:** the desk suggests the Tamil name for common dishes; plates posted in English (including from WhatsApp) get the Tamil name automatically when every word is known.
- **Announce:** “Your menu now shows in Tamil automatically for common dishes.”

### WhatsApp

#### `wa_tamil_commands_enabled` — Tamil / Tanglish commands
- **What changes:** ரத்து, நிலை, பணம் செலுத்து, *pack aachu*, *kuduthaachu* … work like the English commands.
- **Test:** each alias in the WhatsApp simulator (`/wa`); a dish or street name starting with the same letters must not trigger a command.

---

## 3. Switching on (and back off)

1. Staging: Admin → Features → switch on → run the **Test** steps above.
2. Production: switch on at a quiet hour. Admin → Activity records who changed it.
3. Watch support tickets and errors for a day; then announce (WhatsApp broadcast, Instagram, kitchen flyers).
4. If something goes wrong, switch it off. The feature disappears for users; data already saved (notes, leave dates, served areas) is kept and returns when the flag is switched on again.

Release state is checked by `apps/api/src/releaseToggles.test.ts` (every toggle off) and by each feature's own test file (toggle on).

---

## 4. Always on (not toggled)

These fix wrong behaviour or are internal tools, so they shipped live:

- **Fixes:** no default PIN (600119) for new customers or forms; delivery-distance PIN centres for every area; no invented ₹25 fee or default cut-off / delivery window; friendly order-page errors with retry; admin “open settlements” list shows every unpaid day; WhatsApp: more than 3 options sent as a list, status paging, support contact in Help, expired-checkout notice, unsupported media reply; customer messages for delayed / delivery-problem orders; worker catches up missed daily jobs; today's plate trim no longer changes the usual capacity.
- **Ops tools (Admin):** cook status actions and corrections (including mobile change), take a dish off sale, fix an order's delivery text, add area names, activity log, stuck notifications, cook / order filters and paging, CSV exports, waitlist vs supply, admin roles (`ADMIN_SCOPES`).
- **Data checks:** structured bank details (holder, account, IFSC) at enrollment; menu templates up to 40 plates; cook kitchen location and area name capture (so near-me search has data when it launches).
- **Under existing flags:** cart line edits (`multi_kitchen_cart_enabled`), recommendations by area (`recommendations_enabled`), sponsored-slot rules (`ads_enabled`). “Rider failed — I'll deliver” only appears on partner-delivery orders (`partner_delivery_enabled`).
