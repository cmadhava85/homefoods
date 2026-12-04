# Pending items (LocalMeals / HomeSamayal)

Last updated: 2026-12-02 (feature-toggle gap-fill + ops triage). Migrations through **`0041_webhook_recovery`**.

Product code for the lunch pilot + MVP-2 polish is **built**. Remaining work is mostly **ops / vendor / human**, not new features.

---

## Human must do (blocks taking real money)

| # | Item | How |
|---|------|-----|
| 0 | **Apply cost lean profile** | `cd infra/terraform && terraform apply` after setting `api_url` / `worker_url` (CI Run URLs). Redeploy so `--cpu=0.5` + push worker ship. Pause any leftover B/D Scheduler jobs in Console if they pre-exist. [COST.md](./COST.md) |
| 1 | **Rotate secrets** (if not done since `tfplan-solo-cost` leak) | `./scripts/rotate-secrets.sh` → update Razorpay + Meta dashboards → redeploy → disable old SM versions. [RUNBOOK §11](./RUNBOOK.md) · [OPS P0-1](./OPS_READINESS.md) |
| 2 | **Alerts live** | `alert_email` set — after apply, confirm the Monitoring channel email + test-fire once ([OBSERVABILITY.md](./OBSERVABILITY.md)). |
| 3 | **Status page** | Bucket enabled in tfvars — after apply, confirm `terraform output status_page_url` loads (HTML uploaded on apply). |
| 4 | **Legal / support GitHub vars** | Repo → Settings → Variables: `NEXT_PUBLIC_LEGAL_ENTITY_NAME`, `NEXT_PUBLIC_LEGAL_ADDRESS`, `NEXT_PUBLIC_LEGAL_EFFECTIVE_DATE`, `NEXT_PUBLIC_SUPPORT_EMAIL`, `NEXT_PUBLIC_SUPPORT_PHONE`, `NEXT_PUBLIC_GRIEVANCE_OFFICER_NAME`, `NEXT_PUBLIC_GRIEVANCE_OFFICER_EMAIL` (+ optional GSTIN). Deploy enables `LEGAL_STRICT` only when all required vars are set. |
| 5 | **WhatsApp phone test** | `npm run ops:whatsapp` then Meta → test recipient → OTP / Menu / pay on a real phone. [OPS_TESTING.md](./OPS_TESTING.md) |
| 6 | **WA utility templates** | Register pay / status / refund / menu templates and cook `ORDER_PAID`, `LATE_REQUEST`, `CANCEL_REQUEST` templates; set matching `WHATSAPP_TMPL_*` on the worker. Cook alerts fail visibly rather than sending invalid free-form messages outside the 24h window. |
| 7 | **Post-deploy smoke + drills** | `API_URL=… ALLOW_REMOTE_PROBE=1 npm run ops:test` then live UPI → cook desk → Mark paid. Load: `npm run ops:load`. Restore: `npm run ops:restore`. [OPS_TESTING.md](./OPS_TESTING.md) |
| 8 | **On-call roster** | Fill names/phones in [INCIDENTS.md](./INCIDENTS.md#on-call-roster). |
| 9 | **Push + green CI** | Local tree has uncommitted CI/feature work — open a PR (main requires PR + CI) so Deploy Cloud Run can run. |

---

## In repo — done (do not rebuild)

| Area | Notes |
|------|--------|
| Lunch loop | OTP, browse, order/pay, cook pack→deliver, EOD + Mark paid, WA + worker outbox |
| MVP-2 polish | Intake pause, fulfillment toggles, menu templates, FSSAI onboard help, lean WA (flag) |
| Admin Features | Essentials ON; growth/MVP-3/ads/reviews/discounts OFF by default; gap-fill kill switches added |
| CI / web image | `next build` in CI + Docker web job; typecheck all workspaces |
| Support path | Contact page, requestId in errors, TicketCreated WA, SLA breach log + Admin highlight, cook tickets, status HTML stub |
| Incidents | [INCIDENTS.md](./INCIDENTS.md), issue template, labels `incident` / `sev1–3` / `recurring` |
| Schema gate | API/worker refuse boot when migrations lag (`ALLOW_SCHEMA_BEHIND` escape hatch) |
| Uploads GCS | Bucket + `GCS_UPLOADS_BUCKET` on API |
| Staging smoke (historical) | Prior 7/7 on staging API URL — re-run after next deploy |

---

## Intentionally deferred (not “pending build”)

| Item | Horizon |
|------|---------|
| Shadowfax / live partner delivery | Vendor contract — mock/HTTP scaffold ready ([LOGISTICS.md](./LOGISTICS.md)) |
| IVR (Exotel/Twilio) | Stub only |
| RazorpayX auto cook payouts | Blocked on RM / Route RBI — Mark paid is production ([PAYOUTS.md](./PAYOUTS.md)) |
| Party catering go-live | Built, `catering_enabled` OFF until lunch pin stable ([MVP3.md](./MVP3.md)) |
| Ads / reviews / week discounts / P2 growth | Built, flags OFF |
| PostGIS radius, pantry, tiffin, auto-subscriptions | Later ([ROADMAP.md](./ROADMAP.md)) |
| Self-delivery fee / distance limits | Keep OFF until GPS/PIN centroids reliable |
| Dec 2026 gap-fix leftovers (SMS, tips, one payment across kitchens, ads phases, IVR, rider re-booking, second payment provider) | Details + where to start: [FUTURE_WORK.md](./FUTURE_WORK.md) |

---

## Ops ritual (every day in pilot)

1. Admin → **Features** — flip off if incident  
2. Admin → **Payouts** — Mark paid + UTR after EOD  
3. Admin → **Cooks** — FSSAI + UPI for LIVE kitchens  
4. Admin → **Analytics** — turnover CSV when Route / RBI asks  

Solo launch: keep `SOLO_KITCHEN_SLUG` / `NEXT_PUBLIC_SOLO_KITCHEN_SLUG` = `csk-homemade-delights` until multi-cook; unset both to open enrollment.

---

## Pipeline notes

- **Migrate:** Deploy workflow Cloud Run Job only (RUNBOOK §4). Do not hand-deploy API ahead of migrate.  
- **Branch protection:** **On** — `main` requires PR + CI (`test`, `Docker web build`) + conversation resolution; no force-push.  
- **Mocks on GitHub vars:** `MOCK_*=false`, `AUTH_ENFORCE=true` (aligned with live staging intent). Local laptop stays on mocks until you test live webhooks.  
