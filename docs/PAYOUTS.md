# Cook payouts (admin → kitchen)

How LocalMeals moves **food net** (minus commission / clawback) to cooks after delivery. Customer checkout (Razorpay Payment Links / UPI) is separate — see [SECURITY.md](./SECURITY.md).

**Status legend**

| Path | Status |
|------|--------|
| EOD settlement rows + Admin **Mark paid** + UTR | **Live** (default while Route blocked) |
| Razorpay **Route** `/transfers` → cook linked account (`acc_…`) | **Built in code** — **unavailable** for this merchant under RBI PA / Route eligibility |
| RazorpayX **Payouts** → cook UPI (VPA) from business balance | **Not built** — preferred automation once Razorpay enables X on the MID |
| Auto-debit admin’s personal GPay / consumer UPI | **Out of scope** — no PSP API; do not build |

---

## 1. What settles today

1. Customer pays once (order or week checkout). Platform keeps fee / delivery; food is owed to the cook.
2. Each **DELIVERED** day-line is claimed by **EOD** into a settlement batch per **cook + service date** (`runEodSettlement`).
3. Net to cook ≈ food net − commission − clawbacks (`settlements.net_paise`).
4. Money movement:
   - If `RAZORPAY_ROUTE_ENABLED=true` **and** cook has Route `payoutBeneficiaryRef` (`acc_…`) → adapter `transferToLinkedAccount`.
   - Else → settlement stays **needs manual pay** → Admin pays outside the app → **Mark paid** + UTR.
     (Route defaults **off** while this MID is RBI/PA-blocked — keeps stale `acc_…` from failing EOD every day.)

Before a Route transfer, EOD persists a stable `attemptRef` and marks the batch `PENDING_TRANSFER`.
If the provider response is ambiguous or the API crashes, later EOD runs skip that transfer to
prevent paying twice. Resolve it from the `transfer.*` webhook (which includes `attemptRef` in
notes) or verify the exact transfer in Razorpay before any manual payout; never blindly resubmit.

Ops: [RUNBOOK.md](./RUNBOOK.md) §G. Product money rules: [PRODUCT_DECISIONS.md](./PRODUCT_DECISIONS.md).

LIVE cooks still need **FSSAI + payout UPI or bank note** (Route optional). Whitespace-only UPI counts as missing.

---

## 2. Why personal “UPI → UPI” / GPay automation is not an option

Consumer Google Pay / PhonePe / BHIM require **device auth + UPI PIN**. There is no supported server API for LocalMeals to debit the owner’s personal VPA and credit `cook@upi`.

Do **not** plan scraping, intent hijacks, or storing UPI PINs. Reconciliation also needs settlement id + UTR in Admin, not a chat receipt alone.

---

## 3. Razorpay Route (built, RBI-gated)

- **Product:** Split / transfer from marketplace collections to Linked Accounts (bank or VPA).
- **Code:** `packages/adapters` `transferToLinkedAccount` → `POST /transfers`; EOD uses cook `payoutBeneficiaryRef` only when `RAZORPAY_ROUTE_ENABLED=true` (`isRazorpayRouteEnabled`).
- **RBI / Razorpay (Sep 2025 PA cycle):** Route needs eligibility (e.g. turnover thresholds + payer–payee transparency). Denied accounts settle **100% to the primary merchant account**; vendor pay is then the merchant’s problem.
- **LocalMeals stance:** Keep Route code paths behind the env flag (default off). Do not promise Route to cooks until Razorpay re-enables it for this MID. Continue Mark paid.

Razorpay’s own Route FAQ: when Route is off, explore **RazorpayX** to automate vendor transfers from settled funds.

---

## 4. Planned: RazorpayX Payouts → cook UPI (VPA)

### Goal

After EOD (or an Admin “Pay open” action), debit a **RazorpayX / Current Account business balance** and credit each cook’s **VPA** (`mode: UPI`), then mark the settlement paid from webhooks (UTR / payout id). Fallback remains Mark paid.

This is **not** Route and **not** personal GPay. Money leaves a KYC’d **business** account the owner funds (including Razorpay settlements into that account).

### Prerequisites (Razorpay / bank — owner)

Confirm with Razorpay RM **before** engineering:

1. RazorpayX (or Current Account under X) activated + KYC. New merchants: Lite may be unavailable — expect Current Account.
2. **UPI payouts** enabled. Public docs: UPI from Current Account often limited to **RBL / Yes Bank** CAs — verify for this MID.
3. Balance funding path: Payment Link settlements → account X can debit.
4. API: keys with Payouts scope; **IP allowlist** for Cloud Run egress; **idempotency keys** mandatory on create.
5. Payout **purpose** (e.g. `cook_settlement`).
6. Webhooks: `payout.processed`, `payout.failed`, `payout.reversed` / related → API URL + secret in Secret Manager.
7. Written confirmation that **vendor / cook UPI payouts** are allowed for this marketplace MID.

Limits to design for: UPI often **≤ ₹1 lakh / txn**; fees/tax debit from X balance.

### LocalMeals data (already mostly there)

| Field | Use |
|-------|-----|
| `cook_profiles.payout_upi_id` | VPA for Fund Account type `vpa` |
| `cook_profiles.payout_account_note` | Fallback / bank instructions if no VPA |
| `cook_profiles.payout_beneficiary_ref` | Route `acc_…` only — do not overload with X contact ids without a new column |
| `settlements.*` | Amount, status, gateway batch / UTR |

Suggested later: store RazorpayX `contact_id` + `fund_account_id` per cook (new columns or notes) after first Validate VPA + create.

### Engineering sketch (not implemented)

1. **Adapter** (`packages/adapters`): create/get Contact; create Fund Account (`vpa`); `POST` payout `mode: "UPI"` with idempotency `settlementId|amount|businessDate`; verify X webhooks.
2. **Service:** for open `needsManualPay` rows with valid UPI, enqueue payout; map webhook → settlement `PAID` / failed + cook ledger consistency with today’s Mark paid.
3. **Admin UI:** “Pay via RazorpayX” on open payouts (optional bulk); keep Mark paid.
4. **Secrets / env:** X keys if separate from Payment Links keys; purpose code; debit account id; feature flag e.g. `razorpayx_payouts_enabled` (default OFF).
5. **Tests:** mock X provider; idempotent double-pay; failed payout does not Mark paid.

Do **not** flip any production flag until RM confirmation + test-mode payout to one cook VPA succeeds.

### Interim ops (no X yet)

- Keep cook count small for the pilot.
- EOD → Admin → Payouts → pay each UPI (or **bank bulk** file from settlement amounts) → Mark paid + UTR.
- Analytics turnover CSV for Route / RBI asks remains valid.

---

## 5. Compliance framing (not legal advice)

| Mechanism | Framing |
|-----------|---------|
| Route | Direct split of customer funds to third parties — **PA / Route eligibility**; currently blocked for this MID. |
| Mark paid / bank bulk / RazorpayX from **settled merchant funds** | Merchant pays vendors from **own** balance after PA settles to merchant — Razorpay documents this as the Route alternative. Still confirm X vendor payouts for the MID. |
| Personal GPay automation | Not a regulated product we can integrate. |

Owner should keep GST / books and settlement ↔ UTR audit trail. Product decisions on commission and clawback: [PRODUCT_DECISIONS.md](./PRODUCT_DECISIONS.md).

---

## 6. Decision log

| Date | Decision |
|------|----------|
| 2026-11-25 | Route unavailable (RBI/PA). Manual Mark paid is production path. |
| 2026-11-25 | Prefer future automation via **RazorpayX UPI payouts**, not personal UPI/GPay APIs. |
| 2026-11-25 | No LocalMeals implementation until Razorpay confirms X + UPI payout eligibility for this MID. |

---

## 7. References

- Code: `apps/api/src/services/settlement.ts`, `packages/adapters/src/payments.ts` (`transferToLinkedAccount`)
- Ops: [RUNBOOK.md](./RUNBOOK.md) §G, Admin → Payouts / Cooks / Analytics
- Launch notes: [MVP1_LAUNCH.md](./MVP1_LAUNCH.md) (Route webhooks when unblocked)
- Razorpay: [Route](https://razorpay.com/docs/payments/route), [Route FAQs (RBI / X alternative)](https://razorpay.com/docs/payments/route/faqs), [RazorpayX Payouts](https://razorpay.com/docs/x/payouts/)
- RBI PA Master Direction (Sep 2025): marketplace vs PA settlement expectations — see RBI DPSS publications
