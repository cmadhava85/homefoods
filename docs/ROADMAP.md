# LocalMeals roadmap

Living product roadmap. Locked rules stay in [PRODUCT_DECISIONS.md](./PRODUCT_DECISIONS.md). Shipped MVP-2 slices: [MVP2.md](./MVP2.md). Party/bulk detail: [MVP3.md](./MVP3.md).

## Pilot launch (first town — ops + light product)

| Item | Intent | Status |
|------|--------|--------|
| One pin / apartment cluster | Start with one active residential area; onboard **5–8** reliable home cooks before expanding | **In play** — pin focus `600119` |
| Personal share links | Each cook gets a public kitchen URL to share on WA Status / apartment groups | **Done** — `/kitchen/:slug` (+ desk `/cook/:slug`) |
| FSSAI stays mandatory | Trust signal for LIVE kitchens | **Done** — LIVE gate |
| FSSAI enroll help | Guide / assisted path for ₹100 basic registration on “Want to enroll as a cook” | **Done** — `/cook/onboard` FoSCoS checklist |

## MVP-2 — cook desk + town logistics (next build)

Builds on lunch/week cart. Prefer toggles and reuse of pickup / SELF / partner scaffold.

### Simplify cook desk (busy homemakers)

| Item | Status |
|------|--------|
| One-tap weekly / party templates | **Done** — named `cook_menu_templates` (party packs still MVP-3) |
| Instant sold-out / pause toggle | **Done** — desk intake pause for today |
| FSSAI onboarding help | **Done** — FoSCoS checklist on `/cook/onboard` |

### Town logistics without full-time riders

| Item | Status |
|------|--------|
| Keep hyper-local pin rules | Stay inside current pin / ~2–3 km neighbour trust; radius search only when volume needs it |
| Cook fulfillment toggles | **Done** — cook delivery · pickup · customer arranges (+ partner scaffold) |
| Lean WA status (opt-in) | **Done** — Admin flag + My orders opt-in; Cooking / Ready pings |

### Already shipped (do not rebuild)

Kitchen pickup, SELF Maps delivery, partner delivery **scaffold**, saved plates library, week discount, reviews, Child Pays, post–cut-off cancel.

## MVP-3 — party & bulk catering

Higher-margin small functions (≈20–100 plates). See [MVP3.md](./MVP3.md). **First slice built and dark-launched** behind `catering_enabled` (OFF).

| Item | Notes |
|------|--------|
| Catering combos + MOQ | Cook-defined packs (e.g. Seemantham Feast, Birthday Mini Tiffin) with min plates (15/20+) |
| 48–72h advance cut-off | Longer booking window for bulk veg / leaves / packaging |
| 50% advance + 50% balance UPI | Lock date with half pay; reminder link for balance on delivery day |
| Catering RFQ (optional later) | Quote/request flow if fixed combos are not enough |
| Radius / PostGIS discovery | When multi-pin or true distance filter is needed |

## Ads & kitchen boosts (scaffolded, OFF)

Feature proposal and pilot requirements: [COOK_ADVERTISING.md](./COOK_ADVERTISING.md).

| Item | Notes | Status |
|------|--------|--------|
| `ads_enabled` flag | Kill switch — default **OFF** (Admin → Features) | **Done** |
| `ad_campaigns` | KITCHEN_BOOST + EXTERNAL per pin; Discover sponsored badge + external strip | **Done** (gated) |
| Cook boost request | Desk creates DRAFT; admin activates | **Done** (gated) |
| Monetization | Flat / package pricing later — **not** a % of food | Later when pin volume is healthy |
| Correct serving | One sponsored kitchen per PIN + meal + day; never closed/sold-out; meal targeting | **Next** — Phase 1 |
| Platform-funded pilot | Admin-booked sponsored days, served-day tracking, views/clicks/linked orders | Phase 2 |
| Paid self-service | Cook calendar booking, generated card, approval → Razorpay link, refunds/make-goods | Phase 3 (`ads_paid_enabled`) |

Turn on only after the lunch pin has steady supply. Until then leave `ads_enabled` off.

## P2 growth features (built, all flags OFF)

Built behind Admin → Features flags, default **OFF**. Turn on one at a time after the lunch pilot shows repeat demand.

| Flag | What it does | Before switching on |
|------|--------------|---------------------|
| `repeat_plans_enabled` | Weekly plan per kitchen; customer reviews a pre-filled cart each week and pays. **No automatic charges.** | Confirm cooks post menus a week ahead |
| `multi_kitchen_cart_enabled` | Carts from several kitchens kept in the browser; each kitchen checks out separately | Check customers understand separate payments |
| `area_waitlist_enabled` | Unsupported PINs can ask to be told; Admin → Features shows demand by PIN | Decide who contacts waitlisted customers and how |
| `recommendations_enabled` | "Kitchens you may like" on Discover | Needs ≥ 2 LIVE kitchens in a PIN to be useful |
| `referrals_enabled` | Invite code; both get credit (`REFERRAL_CREDIT_PAISE`, default ₹50) after the friend's first delivered order | `wallet_credit_enabled` on; terms text reviewed; budget agreed |
| `loyalty_enabled` | Credit (`LOYALTY_CREDIT_PAISE`, default ₹50) every `LOYALTY_EVERY_DELIVERED` (default 10) delivered meals | `wallet_credit_enabled` on; budget agreed |

Not built: automatic recurring charges (needs a payment-mandate setup and legal terms), one payment across kitchens, live rider maps (needs a contracted delivery partner), native apps.

## Explicitly later / not near-term

- Pantry shipping, steel tiffin loop  
- Full-time rider fleet / city-wide dark-store ops  
- Cook platform surcharge before pin has healthy supply  
- Live ads / kitchen boosts (code ready; flag off)

## Suggested build order

1. ~~Cook sold-out / pause-today toggle~~  
2. ~~Fulfillment toggles~~  
3. ~~Named weekly templates~~  
4. ~~FSSAI enroll help~~  
5. ~~Opt-in lean WA status~~  
6. Party mode (MOQ + long cut-off + split UPI) when lunch pin is stable — [MVP3.md](./MVP3.md)  
