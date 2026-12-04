# Ops testing (beyond pen-test)

Automated drills + human checks for the lunch pin. Security DAST stays in [DAST.md](./DAST.md) / ZAP; this page is **money, messaging, cut-off, load, restore**.

## Quick run (automated)

```bash
# Against local API
./scripts/run-ops-tests.sh

# Against Cloud Run (defensive money path + webhooks + Scheduler describe)
API_URL=https://localmeals-api-o2ryh2iw2a-el.a.run.app \
  ALLOW_REMOTE_PROBE=1 \
  INTERNAL_JOB_TOKEN="$(gcloud secrets versions access latest --secret=INTERNAL_JOB_TOKEN)" \
  ./scripts/run-ops-tests.sh

# Full mock order→pay→cook (local only; MOCK_AUTH + MOCK_PAYMENTS)
MODE=full API_URL=http://127.0.0.1:4000 ./scripts/run-ops-tests.sh
```

| Script | What it covers |
|--------|----------------|
| `scripts/smoke-staging.mjs` | `/health`, `/ready`, browse, anon auth reject |
| `scripts/ops-drill-money-path.mjs` | Defensive live guards; `MODE=full` mock lunch loop |
| `scripts/payment_security_probe.py` | Forged webhook / mock-confirm / anon admin |
| `scripts/ops-drill-cutoff-eod.mjs` | expire-unpaid + LUNCH cut-off (`force=false`); `RUN_EOD=1` optional; Scheduler ENABLED |
| `scripts/ops-drill-whatsapp.mjs` | Graph + HMAC + API verify challenge |
| `loadtest/run-cloud-browse.sh` | Read-only k6 rush (thresholds in `cutoff-rush.js`) |
| `scripts/restore-drill.sh` | PITR clone + row counts; `--confirm` deletes clone |

npm aliases: `npm run ops:test`, `npm run ops:load`, `npm run ops:restore`.

## Human checklist (cannot fully automate)

1. **Live money** — Place CSK lunch → Razorpay UPI → webhook `PAID` → cook cooking→pack→dispatch→delivered → Admin Mark paid.
2. **WhatsApp phone** — OTP login + menu/pay templates on a Meta-allowed number.
3. **Cut-off window** — One real lunch day: order before lock, confirm Scheduler history after `*/15` tick.
4. **Load** — `./loadtest/run-cloud-browse.sh` while watching SQL connections; log p95 / pass-fail in [RUNBOOK.md](./RUNBOOK.md).
5. **Restore** — `./scripts/restore-drill.sh` then `--confirm`; fill the Restore drill log table in RUNBOOK §13.
6. **Alert test-fire** — [OBSERVABILITY.md](./OBSERVABILITY.md) once after `alert_email` is live.

## Safety

- Remote drills require `ALLOW_REMOTE_PROBE=1`.
- Never `ALLOW_WRITES=true` on k6 against live payments / `MOCK_*=false`.
- `RUN_EOD=1` and `RUN_RETENTION=1` mutate ops state — use after dinner / in a maintenance window.
