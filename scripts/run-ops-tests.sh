#!/usr/bin/env bash
# Run automated ops drills (money / cut-off / WhatsApp / HTTP smoke / payment probe).
# Human-only steps are printed at the end (real UPI, phone OTP, restore drill, load test).
#
#   ./scripts/run-ops-tests.sh
#   API_URL=https://localmeals-api-o2ryh2iw2a-el.a.run.app ALLOW_REMOTE_PROBE=1 ./scripts/run-ops-tests.sh
#   RUN_EOD=1 INTERNAL_JOB_TOKEN=… ./scripts/run-ops-tests.sh
#
# Full mock money path (local API with MOCK_AUTH/PAYMENTS):
#   MODE=full API_URL=http://127.0.0.1:4000 ./scripts/run-ops-tests.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

API_URL="${API_URL:-${SMOKE_API_URL:-http://127.0.0.1:4000}}"
export API_URL SMOKE_API_URL="$API_URL"
export ALLOW_REMOTE_PROBE="${ALLOW_REMOTE_PROBE:-0}"
# Live revisions may still lack /ready until next deploy
export ALLOW_READY_MISSING="${ALLOW_READY_MISSING:-1}"

PASS=0
FAIL=0
run() {
  local name="$1"
  shift
  echo ""
  echo "======== $name ========"
  if "$@"; then
    PASS=$((PASS + 1))
    echo "OK  $name"
  else
    FAIL=$((FAIL + 1))
    echo "FAIL  $name"
  fi
}

run "HTTP smoke" node scripts/smoke-staging.mjs
run "Money-path drill (${MODE:-defensive})" node scripts/ops-drill-money-path.mjs
run "Payment security probe" env API_URL="$API_URL" ALLOW_REMOTE_PROBE="$ALLOW_REMOTE_PROBE" \
  python3 scripts/payment_security_probe.py
run "Cut-off / EOD drill" node scripts/ops-drill-cutoff-eod.mjs
# smoke-whatsapp imports packages/adapters/dist
run "WhatsApp drill" bash -c 'npm run build -w @localmeals/adapters --silent && node scripts/ops-drill-whatsapp.mjs'

echo ""
echo "======== Summary ========"
echo "Automated groups: $PASS passed, $FAIL failed"
echo ""
cat <<'EOF'
Human checklist (not automated):
  [ ] Real Razorpay UPI → webhook PAID → cook desk → delivered → Admin Mark paid
  [ ] WhatsApp OTP + menu/pay on a real phone (Meta test number if needed)
  [ ] Observe lunch cut-off window once; confirm Scheduler job history in Console
  [ ] Cloud browse load: ./loadtest/run-cloud-browse.sh
  [ ] Restore drill: ./scripts/restore-drill.sh   # then --confirm to delete clone
      Record RTO in docs/RUNBOOK.md § Restore drill log
  [ ] Test-fire one Monitoring alert (docs/OBSERVABILITY.md)

See docs/OPS_TESTING.md
EOF

exit "$FAIL"
