#!/usr/bin/env bash
# Read-only k6 browse rush against a Cloud Run (or local) API.
# Never sets ALLOW_WRITES — safe capacity signal for f1-micro / pool limits.
#
#   ./loadtest/run-cloud-browse.sh
#   API_URL=https://localmeals-api-….run.app PEAK_VUS=40 ./loadtest/run-cloud-browse.sh
#   QUICK=true ./loadtest/run-cloud-browse.sh   # ~30s script smoke
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
API_URL="${API_URL:-${BASE_URL:-https://localmeals-api-o2ryh2iw2a-el.a.run.app}}"
API_URL="${API_URL%/}"
PEAK_VUS="${PEAK_VUS:-40}"
KITCHEN_SLUG="${KITCHEN_SLUG:-csk-homemade-delights}"
QUICK="${QUICK:-false}"

echo "k6 browse · BASE_URL=$API_URL · PEAK_VUS=$PEAK_VUS · QUICK=$QUICK"
echo "Watch Cloud SQL num_backends + Cloud Run latency while this runs."
echo "Record results in docs/RUNBOOK.md (capacity notes / restore-adjacent)."

if ! command -v docker >/dev/null 2>&1; then
  echo "docker required (grafana/k6 image). Install Docker or run k6 locally." >&2
  exit 1
fi

# ALLOW_429=true (default): shared egress IP will hit RATE_LIMIT_MAX on live — 429 is success.
# For a true capacity run with raised limits: ALLOW_429=false PEAK_VUS=…
docker run --rm -i \
  -e BASE_URL="$API_URL" \
  -e KITCHEN_SLUG="$KITCHEN_SLUG" \
  -e PEAK_VUS="$PEAK_VUS" \
  -e QUICK="$QUICK" \
  -e ALLOW_429="${ALLOW_429:-true}" \
  grafana/k6 run - < "$ROOT/loadtest/cutoff-rush.js"
