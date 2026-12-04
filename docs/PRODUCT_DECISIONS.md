# Product decisions (keep these)

Decided for HomeSamayal (formerly LocalMeals) launch and near-term roadmap. Do not reverse without an explicit product change.

**Public brand:** customer-facing name is **HomeSamayal**. Repo/package names may still say `localmeals`.

## Features & logistics

| Decision | Rule |
|----------|------|
| Who flips features | **Admin → Features** — turn capabilities on/off as pin demand / trend warrants |
| Launch defaults | **Customer + cook essentials only** (ordering, late orders, WhatsApp outbound, kitchen follow, wallet credit, EOD settlement, UPI QR for pickup when pickup exists). Everything else stays **OFF** until Admin enables it |
| Optional kill switches | Favorites, cancel-after-cutoff, order concerns, address change, week cart, account deletion, cook apply, intake pause, menu templates, cook identity, WA Add/My menu, cook tickets — each has an Admin flag (defaults ON where already live; `customer_arrange_enabled` OFF). Solo env still forces cook apply closed |
| Not toggled | OTP login, Razorpay webhooks, pack/dispatch/deliver, Admin itself — always on |
| Delivery | **Cooks deliver themselves** (`deliveryType: SELF`). No delivery-partner / rider fleet in MVP-1 |
| Partner delivery flag | `partner_delivery_enabled` stays **OFF** until an explicit ask when a pin is ready — do not offer Shadowfax / rider assign by default |
| Reviews / week discounts | Code exists behind flags; defaults **OFF** for MVP-1 (see sections below) |

## Monetization

| Decision | Rule |
|----------|------|
| Customer platform fee | **Admin-set, once per checkout / payment** (Admin → Features → Pricing; seed ₹7, ₹0 on first boot in solo mode; max ₹50) — multi-day week cart = one fee, not per day |
| Cook commission | **Admin-set % of food net** (seed **5%**, max **10%**), optional **per-cook override** (Admin → Cooks). Deducted at EOD settlement (`settlements.fees_paise`) — never added to the customer bill. While `SOLO_KITCHEN_SLUG` is set (own-kitchen site), commission is forced **0%** on new orders |
| Rate changes | Fee and commission are **snapshotted on each order / booking** (`platform_fee_paise`, `commission_bps`) — changes apply to **new orders only**. Orders placed before the migration keep 0% commission |
| Delivery fee | **Self-delivery fee → cook** when the cook delivered it (`DELIVERED`, logistics `SELF`), paid in full at EOD, no commission. Partner-delivered lines and pickup: platform keeps it (pays the partner). Platform keeps platform fee + commission + convenience fee |
| Cook payout trigger | Only on **DELIVERED** (marked by cook / partner). Payout per line = food net − commission + self-delivery fee, stamped on the order (`settled_payout_paise`) |
| Ticket routing | Category → owner: food quality / wrong item / SELF missing·delay → **COOK** (kitchen WA + cook desk). Payment, cook-raised, door-no-answer, OTHER, partner missing·delay, foodborne (ops-led) → **PLATFORM** (admin WA). Foodborne also pings the cook. Admin can reassign owner. |
| Refund liability | On refunds of **DELIVERED** orders only, admin picks **COOK** (default) or **PLATFORM** fault. COOK fault: cook gets nothing for refunded food (FOOD_ONLY still pays the self-delivery fee). PLATFORM fault: cook keeps food − commission + self-delivery fee — the platform absorbs the refund. Refunds before delivery have no fault choice: the cook is paid nothing (API rejects PLATFORM with 409) |
| Convenience fee on cancel | Not refunded when the **customer** cancels (gateway already charged it); refunded on cook / platform-fault refunds |
| Refund after payout | Recovery (`CLAWBACK_PENDING`) = what the line paid the cook (`settled_payout_paise`) − what the refund still lets them keep (`cook_payout_paise`) |
| Chargebacks | `payment.dispute.*` freezes unsettled lines of that payment; won/closed releases only those holds; lost → ops decides liability |
| Ads / kitchen boosts | Scaffolded behind `ads_enabled` (**default OFF**). Flat boost packages later — **not** a % of food. Turn on only when pin volume is healthy. Sold as exclusive **sponsored days** (one per PIN + meal + day), card generated from the kitchen profile, platform-funded pilot before charging — [COOK_ADVERTISING.md](./COOK_ADVERTISING.md) |

## Trust & reviews (MVP-2)

| Decision | Rule |
|----------|------|
| Public kitchen reviews | **Yes** — customers need trust signals |
| Cook opt-in | **No** — reviews are platform-standard for every LIVE kitchen |
| Who can review | Customer with a **completed paid** order only |
| Cook control | **Reply** allowed; cannot hide the feature or delete reviews |
| Soft launch | Optionally show aggregate only after **N** orders so new kitchens aren’t killed by one bad day |
| MVP-1 | Use FSSAI, photos, menu clarity, “orders this week” — **no** star ratings yet |

## Multi-day / week cart discounts

| Decision | Rule |
|----------|------|
| Idea | Good for customer happiness + week lock-in |
| Who sets it | **Cook-controlled** optional rule (e.g. % off food when ≥ N days) |
| Platform promos | No mega-sale / coupon stack in early versions |
| Cap | Soft max (~15%) so cooks don’t underprice themselves |
| MVP-2 | Cook-controlled week % (cap 15%, min days) — see `docs/MVP2.md` |

## Explicitly out of MVP-1

Shadowfax / partner delivery, IVR, public ratings/reviews, multi-day discount engine → **MVP-2+**.

## Roadmap (town growth)

Full table: [ROADMAP.md](./ROADMAP.md). Placement:

| Theme | When |
|-------|------|
| Pilot: one pin, 5–8 cooks, shareable `/kitchen/:slug` | Now (ops) |
| Cook sold-out toggle, fulfillment toggles, weekly templates, FSSAI enroll help, opt-in lean WA status | **MVP-2** polish |
| Party / bulk catering (MOQ, 48–72h cut-off, 50% advance UPI) | **MVP-3 — built, OFF** (`catering_enabled`) — [MVP3.md](./MVP3.md) |
| Radius / PostGIS, catering RFQ, pantry, tiffin | MVP-3+ |

Do not switch party mode on until the lunch pin is stable. Keep customer WA lean by default (status spam stays opt-in).

### Party / bulk catering rules (locked for the first slice)

- **Fee:** one platform fee per booking (the admin-set value), charged with the advance. The cook commission is snapshotted on the booking; admin pays the cook food − commission (`cookPayoutPaise`).
- **Split:** advance = 50% of food (rounded up) + fee; balance = remaining food, due before the event.
- **Bounds:** MOQ ≥ 10, ≤ 150 plates per booking, cook cut-off 48–72 h, events ≤ 60 days ahead, per-day party-plate cap per kitchen.
- **Cancellation:** customer free before the advance, full refund until the cut-off, support after; cook-cancel = full refund; admin may refund partially.
- **Payout:** manual (admin marks cook paid with UTR) — not part of lunch EOD batches.

## Channels

- Razorpay Payment Links + webhooks; Meta WhatsApp Cloud API
- Lean customer WA (no cooking/packed spam); cook Status anytime
- Flip `MOCK_PAYMENTS` / `MOCK_WHATSAPP` only after public webhooks work
