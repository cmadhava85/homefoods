# Feedback: Making LocalMeals more competitive

## Executive feedback

The competitor report's strongest recommendation is to make the basic experience dependable before adding more features. LocalMeals should focus on a customer finding a suitable meal, understanding the total, paying once, receiving the meal on time, and getting help when needed.

The most promising positioning to test is:

> Order home-cooked food from a neighborhood cook, choose the days that suit you, and see the full price before paying.

This is a product hypothesis, not a claim that competitors do not offer these benefits. Use words such as "verified", "trusted", and "on-time" only when the corresponding checks and results support them.

**Scope:** This feedback compares the supplied [competitor report](../../../../Downloads/home_cooked_food_competitor_deep_dive_updated.md) with the repository and its current working tree. Some functionality exists only behind flags, uses mock integrations, or includes uncommitted work. Presence in the code does not establish that it is deployed or working for a real customer. The competitor report also did not verify completed purchases or deliveries.

## Feedback on the report's recommendations

| Recommendation | Feedback | Suggested action |
|---|---|---|
| Browser-first ordering | **Strong priority.** A shareable link and no mandatory app download can reduce first-order friction. | Verify the entire mobile browser journey, including OTP, payment, confirmation, and support. |
| A clear single-meal purchase | **Strong priority.** A low-commitment trial is a good starting point. | Make the meal, date, portion, delivery eligibility, and complete price clear before payment. |
| "My Home Cook" | **Promising differentiator.** Customers may value a relationship with a cook, but this needs evidence. | Complete and validate the profile and favorites work already present in the working tree; measure repeat orders from the same cook. |
| Flexible weekly meals | **Agree, but build on existing work.** A multi-day cart and cook-defined discount already exist in the repository. | Improve date selection, cutoff and cancellation explanations, and sold-out handling before adding recurring billing. |
| Family-paid meals | **Useful for a specific audience, not a prerequisite for everyone.** Child Pays and accepted family links already exist. | Test the current flow with families and improve consent, privacy, and payer/recipient communication. |
| Apartment or office delivery | **Good experiment, not yet a software project.** Savings depend on real delivery density and cooperation. | Pilot one agreed pickup point manually and measure cost, timeliness, and convenience. |
| Regional and family recipes | **Good merchandising idea.** It can make cooks and meals memorable. | Highlight accurate descriptions and photos supplied with the cook's permission; avoid unsupported health or allergy claims. |
| Favorites, reorder, and reviews | **Important for retention, but do not rebuild them from scratch.** Reviews and reorder paths exist; favorites are present in the current working tree. | Finish testing, make the next available meal easy to order, and keep reviews tied to completed orders. |
| Subscriptions, multi-kitchen carts, AI, and many cities | **Defer.** These add payment, delivery, support, and supply complexity. | Reconsider only after repeat demand and single-kitchen operations are reliable. |

## What already exists

The repository already contains a browser storefront, PIN-based discovery, saved delivery addresses, single-day ordering, multi-day checkout, cutoff rules, reviews, order status and cancellation flows, a cook desk, and admin tools. The documented [MVP-2 features](MVP2.md) include week discounts, Child Pays, pickup, and opt-in WhatsApp updates. Cook profiles and favorites are also present in the current working tree.

That means the immediate opportunity is often to **complete, verify, simplify, and operate existing features**, rather than add another version of them. The existing [roadmap](ROADMAP.md) and [product decisions](PRODUCT_DECISIONS.md) should remain the starting point.

## P0: Before taking real customer orders

**Implementation status (code):** server-quoted checkout with a confirmed-amount check, clearer payment recovery on the pay page, payment-problem reports for unpaid/failed/cancelled orders, clearer unsupported-area copy, and an explicit admin FSSAI confirmation before a kitchen is shown as verified are now in the repository. The operational items below — real support details and staffing, food-safety procedures, production security, monitoring and payment-provider verification — still need to be completed and checked by the team.

### 1. Make the reviewed price authoritative

- Obtain the complete price from the server for the selected meal, date, quantity, address, fulfillment option, payment method, discount, and credit. Show food, delivery, platform fee, convenience fee, discount, credit, and final payable amount separately.
- Bind the customer's confirmation to that quote. If the menu, fees, discount, availability, or credit changes before order creation, show the revised amount and ask for confirmation again. Do not silently charge a different amount.
- Preserve the current business rules: the platform fee is once per checkout, and the week discount applies to eligible food rather than delivery or platform fees.
- The [confirmation dialog](../apps/web/src/components/ConfirmPayDialog.tsx) now shows the server quote from [order pricing](../apps/api/src/services/orders.ts), so environment fee overrides and menu-price changes are reflected before payment, and checkout returns 409 if the amount to pay differs from what was confirmed.
- Test single-day and weekly orders, pickup and delivery, payment methods, credit opt-out, stale quotes, changing prices, and amounts that include paise.

### 2. Make payment and confirmation recoverable

- Verify an actual payment-provider test flow and webhook delivery in a safe staging environment. Conduct any real-money check only with the operator's approval.
- Handle payment success with a delayed confirmation, payment failure, expired links, duplicate callbacks, browser refresh, and retries without charging twice.
- Show an order reference, payment status, next step, and an easy way to get help. Reconcile payment-provider records against orders and refunds.
- Clearly distinguish "payment pending", "paid", "cook preparing", and "delivered"; never present an uncertain payment as completed.

### 3. Check whether the address is really serviceable

- Ask for the customer's PIN early, then confirm the selected address and applicable delivery option before payment. A PIN match by itself should not be represented as proof that a particular address can be served.
- If an area is unsupported, explain that clearly and offer an optional notification when service expands. Do not imply that changing to the pilot PIN makes the customer's actual address eligible.
- Show the delivery window, fee, cutoff, pickup alternative when available, and what happens if the cook cannot fulfill the order.

### 4. Establish real support and fair recovery

- Publish real support and business details, staffed hours, and an accessible phone or messaging channel. The [legal configuration](../apps/web/src/lib/legal.ts) can be incomplete, so verify the actual deployment rather than assuming contact details are configured.
- Make "Where is my order?", "Missing item", "Food quality", and "Payment/refund issue" easy to report from an order. The app already has concern and ticket flows; improve their discoverability, ownership, updates, and escalation.
- Explain cancellation deadlines, partial or full refund rules, refund destination, and expected processing time before payment and on the order page. Give customers a reference and updates until the issue is resolved.
- Provide a contact route that remains usable if the app or API is unavailable. Publish only response-time promises the team can actually meet.

### 5. Treat food safety and trust as operations, not badges

- Collect and keep current the information required to operate each kitchen; have a qualified adviser confirm applicable food-business, consumer, privacy, and tax requirements.
- The [LIVE gate](../packages/domain/src/cookGates.ts) checks for an FSSAI number and payout details, among other conditions. A number being present is not, by itself, independent verification. Record the check and its date before presenting a verification claim.
- Ask cooks to maintain accurate ingredients, portions, vegetarian/non-vegetarian labels, and known allergens. Keep "not listed / ask the cook" distinct from an affirmative "free from" claim, and account for possible cross-contact.
- Define practical procedures for safe preparation, packaging, handoff, complaints, and suspected food-safety incidents. Do not make medical or dietary-suitability promises without a reliable basis.

### 6. Verify operational and security readiness

- Confirm authentication, access control, secrets, payment and messaging configuration, backups, restore procedures, monitoring, and alert delivery in the environment that will serve customers.
- Review the historical findings in [operational readiness](OPS_READINESS.md), confirm which have actually been remediated, and assign owners to the remainder. Do not treat an old report as proof of the current production state.
- Alert on failed payments, webhook delays, undelivered notifications, checkout errors, database readiness, and overdue support cases. Assign an operator and a backup for the lunch window.
- Use a small, approved pilot and a rollback/feature-disable plan before expanding.

## P1: Customer experience improvements

**Implementation status (code):** kitchen pages now show the service area and how many reviews exist before a rating is public; cooks get photo-consent guidance; Discover uses a labelled placeholder instead of stock food photos; kitchen days with both kinds of plates offer a veg-only filter; the confirmation dialog explains per-day cancellation for weekly plans; family payers no longer receive the recipient's address, pickup code, reviews or support tickets, and the Family page explains what each person can see; and the cook desk shows how many plates of each dish to cook. The growth experiments below are operational and still to be run.

### Discovery and the first order

- Make the home page answer immediately: what the service is, where it operates, when food arrives, and how to start. Present **Order one meal** and **Plan selected days** without implying an automatic subscription.
- Keep browsing possible before sign-in where practical; ask for authentication and address details at the point they are needed. Preserve the selected kitchen and meal through sign-in.
- Show only actionable availability: open, sold out, cutoff passed, or the next available date. Offer a useful next step rather than an empty page.
- Show accurate meal photos or a clearly identified placeholder. [Discovery](../apps/web/src/app/discover/DiscoverClient.tsx) currently has stock-photo fallbacks; avoid letting them appear to be photographs of a specific cook's meal.
- Use one consistent customer-facing brand across the site, messages, receipts, and support. The report calls the product HomeSamayal while the repository uses LocalMeals; choose the intended public name.

### Meal details and accessibility

- Improve meal cards with contents, approximate portion, price, service date, cutoff, delivery window, spice options, dietary labels, and known allergens. The existing menu supports portion notes and allergen information; improve completeness and accuracy rather than replacing it.
- Allow relevant filters such as vegetarian/non-vegetarian, available date, price, and cuisine only when the underlying data is reliable. Do not imply a dish is safe for an allergy or health condition based on an incomplete label.
- Complete English and Tamil copy across menus, validation errors, payments, cancellation, support, and cook workflows. Test text expansion and language switching on real mobile screens.
- Check readable contrast, larger text, keyboard navigation, screen-reader labels, visible focus, and comfortable touch targets. Keep the ordering flow usable on slower connections.

### Cook identity and trust

- Give each cook a useful profile: a consented photo, short introduction, cuisine, specialties, service area, upcoming meals, and factual registration information. Do not reveal a private home address.
- Complete the existing [cook identity](../apps/web/src/app/cook/[slug]/CookIdentityCard.tsx) and [favorites](../apps/web/src/components/FavoritesPanel.tsx) work, verify permissions and mobile presentation, and deploy only when ready.
- Show genuine reviews from eligible completed orders, how many reviews contribute to a rating, and a fair response path for cooks. Never create or suppress reviews to manufacture trust.
- Test a simple "Save this cook" journey and a next-menu view before investing in complex personalization.

### Weekly planning and repeat orders

- Keep the existing selected-day cart as the first version of a meal plan. Make dates, meals, quantities, discount eligibility, cutoff, and final price clear before one payment.
- Explain separately what customers can change **before payment**, cancel **after payment**, or request **after the cutoff**. A date selection is not the same as an automatic recurring subscription.
- Improve reorder from order history or a favorite kitchen: show currently available meals and prices, and require confirmation rather than silently repeating an old order.
- Offer optional reminders and favorite-kitchen menu updates with clear opt-in, frequency controls, and an easy stop option. Respect the existing lean WhatsApp policy.

### Family-paid orders

- Simplify the existing Child Pays flow for both the recipient and payer. Explain who chooses meals, who pays, what each person can see, and when the order is confirmed.
- Share only the information needed for payment and delivery updates. Give the recipient control over family links and do not expose address, health information, or order history without appropriate permission.
- Test expired invitations, a payer declining, changed prices, failed payment, and cancellation/refund communications.

## P1: Cook and operations improvements

### Make the cook desk practical

- Provide a short onboarding checklist with clear progress, required documents, support, verification status, and realistic activation time.
- Make it quick to post a menu, copy a weekly template, set available portions, pause sales, adjust a cutoff, and mark an item sold out. These capabilities are partly present; test them with cooks rather than adding unnecessary controls.
- Give cooks a clear daily preparation and fulfillment view: item quantities, customer-approved instructions, cutoff, delivery window, and exceptional orders. Avoid showing more personal data than the cook needs.
- Show orders that need attention, such as a late request, cancellation request, missing delivery, or customer concern. Provide a cook support route.
- Show a plain-language payout breakdown: food value, discounts, commission, adjustments, expected payout, payout status, and a reference. Keep manual payouts and reconciliation until any automated provider is genuinely ready.

### Improve day-to-day service

- Define who accepts each support case and how missed deliveries, unavailable meals, payment disputes, and cook cancellations are resolved.
- Track actual delivery handoff times and reasons for late or failed orders. Communicate a delay proactively rather than making customers chase an update.
- Give admins a small operational dashboard for orders awaiting payment, kitchens paused or sold out, delivery exceptions, unresolved tickets, refunds, and pending payouts.
- Keep feature flags for pickup, delivery partners, family payment, messaging, and catering aligned with what the team can actually fulfill. Partner delivery is a scaffold/integration option, not proof of an active delivery contract.

## P1: Growth experiments

### Pick one audience and one area

Start with one neighborhood and a clearly defined group, such as working professionals, students, or families. Interview customers and cooks about current food choices, price expectations, delivery windows, portion size, and willingness to order again.

### Test a "meet the cook" loop

1. Discover a cook serving the customer's area.
2. Try one meal at a clear all-in price.
3. Invite an honest review after delivery.
4. Let the customer save the cook and select future dates.
5. Measure whether the customer returns to the same cook.

### Test a shared delivery point manually

Partner with one willing apartment, hostel, or office. Obtain permission for the pickup point, agree on the window and handoff responsibility, and let customers place separate orders. Compare actual delivery cost per meal and on-time performance with ordinary deliveries. Build group-order software only if the experiment works.

### Build trust through local discovery

- Make shareable kitchen and meal links easy for cooks to use in their own communities, with accurate descriptions and availability.
- Improve mobile page speed, search visibility, and local landing pages without claiming coverage in areas that cannot be served.
- Consider a small referral experiment only after customers return voluntarily; make the rules and funding clear. Keep paid boosts and advertising secondary to a fair, useful marketplace.

## P2: Consider after the pilot works

**Implementation status (code):** repeat plans (review-and-pay, no automatic charges), a multi-kitchen cart with a separate checkout per kitchen, a service-area waitlist, recommendations, referral credit and loyalty credit are built behind Admin → Features flags that are all **off** by default. See the [roadmap](ROADMAP.md) for what to confirm before switching each on.

- **Recurring subscriptions:** only after repeat demand is clear; define consent, pause/skip deadlines, price changes, cancellation, billing failures, and refunds first.
- **Multi-kitchen checkout:** only after the cost and complexity of single-kitchen delivery are understood; define separate fulfillment, cutoffs, refunds, and payouts.
- **More service areas:** expand one nearby cluster at a time after confirming cook capacity, demand, support coverage, and delivery economics.
- **Live rider maps, loyalty points, recommendations, and native apps:** use actual customer feedback to justify each one; none should come before reliable delivery and support.
- **Catering:** the repository already has a dark-launched [catering slice](MVP3.md). Validate lunch operations, capacity, policy, and payouts before enabling it.

## Suggested pilot measures

Set targets and a measurement owner before launch; the examples below are starting points, not established results. Report the sample size as well as percentages.

| Measure | Definition | What it shows |
|---|---|---|
| First-order conversion | First-time customers who place a paid first order / first-time customers who start checkout in the same cohort and conversion window | Whether the purchase journey is understandable. |
| Payment reconciliation | Paid attempts matched to one correct order and amount / all paid attempts | Whether customers are charged and confirmed correctly; investigate every mismatch. |
| On-time delivery | Orders delivered within the promised window / delivered orders with a recorded window | Whether delivery promises are reliable. Track missing windows separately. A 95% pilot goal is illustrative and should be agreed with operations. |
| 30-day repeat | Customers with a second delivered order within 30 days / customers whose first delivered order was at least 30 days ago | Whether the experience brings customers back. |
| Same-cook repeat | Repeat customers who next order from the same cook / repeat customers | Whether the cook relationship may be a differentiator. |
| Complaints and refunds | Orders with a complaint or refund / delivered or paid orders, as appropriate | Whether quality, delivery, or expectations need attention. |
| Support responsiveness | Time to first useful human response and time to resolution, measured against published staffed hours | Whether help is dependable. |
| Contribution per order | Net customer receipts after discounts and refunds, minus cook payouts net of recoveries, delivery, packaging, payment costs, and other variable costs | Whether growth can cover operating costs. Account for taxes consistently and do not count a discount or refund twice. |

## A practical first pilot

1. **Prepare:** choose one audience and service area; interview potential customers and onboard a small number of cooks. Confirm safety, support, pricing, and delivery responsibilities.
2. **Trial:** offer a small set of one-time meals. Observe real users completing the browser journey and capture payment, delivery, and support issues.
3. **Repeat:** invite satisfied customers to select future dates or save a cook. Compare actual repeat behavior with what customers said they wanted.
4. **Group test:** try one shared pickup point with permission. Compare delivery cost and reliability with individual delivery.
5. **Decide:** review the measures, complaints, cook feedback, and contribution per order before adding subscriptions, more areas, or more automation.

## Decisions to make

- Which public brand should customers see: LocalMeals, HomeSamayal, or another name?
- Which customer group and neighborhood should the first pilot serve?
- Who is responsible for food-safety checks, delivery, support, refunds, and cook payouts?
- What delivery window and support hours can the team genuinely sustain?
- Which existing flags and integrations are ready to enable in the pilot environment?

## References

- [Original competitor deep dive](../../../../Downloads/home_cooked_food_competitor_deep_dive_updated.md) — local file supplied for this feedback.
- [Product roadmap](ROADMAP.md), [MVP-2](MVP2.md), and [product decisions](PRODUCT_DECISIONS.md) — existing product scope and rules.
- [Operations readiness](OPS_READINESS.md) and [logistics guide](LOGISTICS.md) — historical readiness findings and delivery integration context.
