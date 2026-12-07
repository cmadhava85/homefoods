# Partner delivery (logistics) guide

How LocalMeals talks to a delivery partner (Shadowfax, Porter, or your own gateway).

**Product rules:** platform flag `partner_delivery_enabled` + cook **Delivery mode = PARTNER**. Customers do not choose the partner — they only choose delivery vs pickup.

## Shadowfax setup — step by step

Do these in order. Keep Admin → Features → **Partner delivery** OFF until Step 7.

### Step 0 — Prerequisites

- `gcloud` logged into project `home-food-513806`
- Repo checked out; you can run `./scripts/rotate-secrets.sh`
- Staging API URL known, e.g.  
  `gcloud run services describe localmeals-api --region=asia-south1 --format='value(status.url)'`
- Pilot cook has **lat/lng**; test customer address has **lat/lng** (Shadowfax rejects missing coords)

### Step 1 — Generate webhook secret (you → Shadowfax)

This is the only token **you** create. Shadowfax will send it back so we can validate callbacks.

```bash
./scripts/rotate-secrets.sh LOGISTICS_WEBHOOK_SECRET

# Copy once (paste into the email to Shadowfax; do not commit)
gcloud secrets versions access latest \
  --secret=LOGISTICS_WEBHOOK_SECRET \
  --project=home-food-513806
```

Cloud Run already mounts this secret as `LOGISTICS_WEBHOOK_SECRET`.

### Step 2 — Request Hyperlocal Marketplace access

Email Shadowfax sales / SFX 360 / your account manager. Ask for **Hyperlocal Marketplace API** staging.

Include:

- Business: LocalMeals / HomeSamayal — home-cooked lunch marketplace (Chennai)
- Staging callback URL: `https://<api-url>/webhooks/logistics`
- Custom header for callbacks: `X-Logistics-Secret: <value from Step 1>`
- Preferred method: `POST`
- Ask them to send: `client_code`, API token **or** `client_id` + `client_secret`, Postman collection

Official docs: [Onboarding](https://developer.shadowfax.in/docs/hyperlocal/marketplace/onboarding) · [Quickstart](https://developer.shadowfax.in/docs/hyperlocal/marketplace/quickstart)

There is **no** self-serve “create API key” page — wait for their automated email.

### Step 3 — Store Shadowfax credentials in Secret Manager

From their email (do **not** invent these):

```bash
# Required
printf '%s' 'CLIENT_CODE_FROM_EMAIL' | ./scripts/rotate-secrets.sh SHADOWFAX_CLIENT_CODE --stdin

# Option A — Token auth (usual for staging)
printf '%s' 'API_TOKEN_FROM_EMAIL' | ./scripts/rotate-secrets.sh SHADOWFAX_API_TOKEN --stdin

# Option B — OAuth instead of token (skip Option A)
# printf '%s' 'CLIENT_ID'     | ./scripts/rotate-secrets.sh SHADOWFAX_CLIENT_ID --stdin
# printf '%s' 'CLIENT_SECRET' | ./scripts/rotate-secrets.sh SHADOWFAX_CLIENT_SECRET --stdin
```

Outbound calls use `Authorization: Token <api_token>` (or Bearer after OAuth). LocalMeals builds that header from SM — you do not pass the token in app code.

### Step 4 — Optional: prove credentials with curl (before flipping LocalMeals)

```bash
TOKEN='…from email…'
curl -sS -X PUT 'https://hlbackend.staging.shadowfax.in/api/v1/order-serviceability/' \
  -H "Authorization: Token ${TOKEN}" \
  -H 'Content-Type: application/json' \
  -d '{
    "pickup_latitude": "12.90",
    "pickup_longitude": "80.23",
    "drop_latitude": "12.91",
    "drop_longitude": "80.23",
    "paid": "true",
    "order_value": 120
  }'
```

If this fails, fix credentials with Shadowfax before Step 5.

### Step 5 — Point LocalMeals at Shadowfax (GitHub + deploy)

Repo → **Settings → Variables** (or your deploy env):

| Variable | Value |
|----------|--------|
| `MOCK_LOGISTICS` | `false` |
| `LOGISTICS_PROVIDER` | `shadowfax` |
| `SHADOWFAX_BASE_URL` | `https://hlbackend.staging.shadowfax.in` (omit in prod — defaults to `https://api.shadowfax.in`) |
| `SHADOWFAX_DEFAULT_CITY` | `Chennai` |

Redeploy **api** (merge PR / run Deploy Cloud Run) so it picks Secret Manager `:latest` + the new vars.

Confirm env on the service:

```bash
gcloud run services describe localmeals-api --region=asia-south1 \
  --format='yaml(spec.template.spec.containers[0].env)'
```

You should see `LOGISTICS_PROVIDER=shadowfax`, `MOCK_LOGISTICS=false`, and secret refs for `SHADOWFAX_*` / `LOGISTICS_WEBHOOK_SECRET`.

### Step 6 — Smoke the webhook auth (without a real rider)

```bash
API_URL="$(gcloud run services describe localmeals-api --region=asia-south1 --format='value(status.url)')"
SECRET="$(gcloud secrets versions access latest --secret=LOGISTICS_WEBHOOK_SECRET --project=home-food-513806)"

curl -sS -X POST "${API_URL}/webhooks/logistics" \
  -H "Content-Type: application/json" \
  -H "X-Logistics-Secret: ${SECRET}" \
  -d '{"sfx_order_id":"sfx_smoke_test","order_status":"ALLOTTED"}'
```

Expect a handled response (order may be “not found” — that still proves auth + parse). Wrong secret → `401`.

### Step 7 — Enable one pilot kitchen

1. Admin → Cooks → set pilot kitchen **lat/lng** + **Delivery mode = Partner rider**.
2. Admin → Features → **Partner delivery** ON (staging only until happy).
3. Place a paid **delivery** order → Pack → Dispatch.
4. Expect status **Finding rider** and a real `partnerShipmentId` (= Shadowfax `sfx_order_id`).
5. Advance with a real SFX callback, or:

```bash
curl -sS -X POST "${API_URL}/webhooks/logistics" \
  -H "Content-Type: application/json" \
  -H "X-Logistics-Secret: ${SECRET}" \
  -d "{\"sfx_order_id\":\"<id-from-dispatch>\",\"order_status\":\"ALLOTTED\"}"
```

Confirm: `ALLOTTED` → **DISPATCHED**; `DELIVERED` → **DELIVERED**; fail/cancel → **LOGISTICS_EXCEPTION**.

### Step 8 — Production

1. Finish staging checklist with Shadowfax.
2. Ask for **production** credentials + share Cloud Run egress IPs if they require whitelist.
3. Store prod values into the same SM secret ids (new versions).
4. Set `SHADOWFAX_BASE_URL` empty or `https://api.shadowfax.in`; redeploy.
5. One live smoke order on a single PARTNER cook, then expand.

### If something fails

| Symptom | Check |
|---------|--------|
| Dispatch: “not configured” / REPLACE_ME | SM still placeholder — re-run Step 3 |
| Dispatch: missing lat/lng | Cook profile + customer address coords |
| Dispatch: Shadowfax 401 | Wrong `SHADOWFAX_API_TOKEN` / OAuth pair |
| Webhook 401 | `X-Logistics-Secret` ≠ `LOGISTICS_WEBHOOK_SECRET` |
| Webhook 503 in prod | Secret empty / not mounted |
| No rider in staging | Normal — staging often simulates; use Sandbox Testing APIs or curl in Step 7 |

## Architecture

```
Cook desk Dispatch
    → API dispatchViaPartner()
    → claim paid PACKED order as ASSIGNING_RIDER
    → LogisticsProvider.createShipment()
    → persist partnerShipmentId + partnerTrackingUrl

Checkout
    → carrier serviceability + delivery quote before payment
    → fail closed when unavailable / unpriced

Partner webhook
    → durable webhook inbox → HTTP 200 after receipt is stored
    → worker applies updates idempotently
    → carrier pickup / DISPATCHED → DISPATCHED
    → carrier DELIVERED → DELIVERED
    → FAILED → LOGISTICS_EXCEPTION
```

| Piece | Path |
|-------|------|
| Provider interface + HTTP/mock | `packages/adapters/src/logistics.ts` |
| Native Shadowfax client | `packages/adapters/src/shadowfaxLogistics.ts` |
| Dispatch + status apply | `apps/api/src/services/partnerLogistics.ts` |
| Webhook | `POST /webhooks/logistics` (`apps/api/src/plugins/logisticsWebhook.ts`) |
| Admin flag + cook mode | Admin → Features / Cooks |
| Cook / customer UI | Desk partner card; confirm “How delivered” |

## Providers

| `LOGISTICS_PROVIDER` / env | Behaviour |
|----------------------------|-----------|
| `MOCK_LOGISTICS=true` (default outside prod) | In-memory mock shipment ids |
| `LOGISTICS_PROVIDER=shadowfax` | **Native** Shadowfax Hyperlocal Marketplace (`ShadowfaxLogisticsProvider`) |
| `LOGISTICS_API_BASE_URL` set (and provider ≠ shadowfax) | **HTTP gateway** (`HttpLogisticsProvider`) — Porter / Borzo / custom |
| Production + none of the above | `unconfigured` (dispatch throws until configured) |

Shadowfax talks to SFX APIs directly (pre-payment serviceability/quote → place order → status / cancel). Partner checkout is blocked if the configured provider cannot quote a valid delivery price. A custom HTTP gateway must implement the LocalMeals quote contract in addition to create/get/cancel before it can serve partner checkouts.

## Environment

```bash
# Local / staging demos
MOCK_LOGISTICS=true

# Native Shadowfax (staging or prod)
MOCK_LOGISTICS=false
LOGISTICS_PROVIDER=shadowfax
SHADOWFAX_CLIENT_CODE=…
SHADOWFAX_API_TOKEN=…                 # or SHADOWFAX_CLIENT_ID + SHADOWFAX_CLIENT_SECRET
# SHADOWFAX_BASE_URL=https://hlbackend.staging.shadowfax.in   # default non-prod
# SHADOWFAX_DEFAULT_CITY=Chennai
# SHADOWFAX_TIMEOUT_MS=15000

# HTTP gateway (Porter / Borzo / custom)
# MOCK_LOGISTICS=false
# LOGISTICS_PROVIDER=porter
# LOGISTICS_API_BASE_URL=https://your-gateway.example.com
# LOGISTICS_API_KEY=…
# LOGISTICS_QUOTE_PATH=/v1/quotes
# LOGISTICS_CREATE_PATH=/v1/shipments
# LOGISTICS_GET_PATH=/v1/shipments/{id}
# LOGISTICS_CANCEL_PATH=/v1/shipments/{id}/cancel
# LOGISTICS_API_TIMEOUT_MS=15000
# LOGISTICS_API_EXTRA_HEADERS={"X-Vendor":"porter"}

# Webhook auth (required in production)
LOGISTICS_WEBHOOK_SECRET=…            # also accepted as X-Logistics-Secret
# Optional dedicated HMAC key (defaults to WEBHOOK_SECRET if unset)
# LOGISTICS_WEBHOOK_HMAC_SECRET=…
```

**Shadowfax requires kitchen + drop lat/lng** on create (cook profile + customer address). Pins starting with `600` map city → Chennai; override via `SHADOWFAX_DEFAULT_CITY` when needed.

### Secrets: what you generate vs what Shadowfax emails

| Secret | Who creates it | Purpose |
|--------|----------------|---------|
| `LOGISTICS_WEBHOOK_SECRET` | **You** (Terraform / `rotate-secrets.sh`) | Shared secret you give Shadowfax; they send it back as `X-Logistics-Secret` on callbacks so we can validate inbound webhooks |
| `SHADOWFAX_API_TOKEN` | **Shadowfax** (email) | Outbound auth to call their API (`Authorization: Token …`) — you cannot invent this |
| `SHADOWFAX_CLIENT_ID` + `SHADOWFAX_CLIENT_SECRET` | **Shadowfax** (email) | Alternate outbound OAuth — use instead of API token |
| `SHADOWFAX_CLIENT_CODE` | **Shadowfax** (email) | Merchant code on every place-order |

Generate + store the webhook secret (already a Secret Manager id wired to Cloud Run):

```bash
# Generate a new value and write Secret Manager (never printed by the script)
./scripts/rotate-secrets.sh LOGISTICS_WEBHOOK_SECRET

# Read once so you can email Shadowfax the custom header value
gcloud secrets versions access latest --secret=LOGISTICS_WEBHOOK_SECRET --project=home-food-513806
```

Tell Shadowfax (callback config):

- Callback URL: `https://<api>/webhooks/logistics`
- Custom header: `X-Logistics-Secret: <value from SM>`
- Method: `POST` (preferred)

When their credential email arrives, paste into SM (do not generate):

```bash
printf '%s' 'client_code_from_email' | ./scripts/rotate-secrets.sh SHADOWFAX_CLIENT_CODE --stdin
printf '%s' 'api_token_from_email'   | ./scripts/rotate-secrets.sh SHADOWFAX_API_TOKEN --stdin
# OR OAuth instead of token:
# printf '%s' '…' | ./scripts/rotate-secrets.sh SHADOWFAX_CLIENT_ID --stdin
# printf '%s' '…' | ./scripts/rotate-secrets.sh SHADOWFAX_CLIENT_SECRET --stdin
```

Then set `LOGISTICS_PROVIDER=shadowfax`, `MOCK_LOGISTICS=false`, redeploy **api**. Keep `partner_delivery_enabled` off until staging is verified.

## HTTP gateway contract (what we call)

Your gateway (or vendor API if compatible) must implement:

### `POST /v1/shipments`

Request:

```json
{
  "externalOrderId": "LM-ABC123",
  "pickup": {
    "address": "CSK Homemade Delights, Blue gate, PIN 600119",
    "contactPhone": "+919876543210",
    "lat": null,
    "lng": null
  },
  "drop": {
    "address": "Tower 1, OMR",
    "contactPhone": "+919840111111",
    "lat": null,
    "lng": null
  },
  "notes": "2× Sambar rice",
  "amountPaise": null
}
```

Response:

```json
{
  "shipmentId": "SF-…",
  "status": "CREATED",
  "trackingUrl": "https://…"
}
```

Aliases accepted: `partnerShipmentId` / `id`, `tracking_url`, status aliases (`rider_assigned`, `ofd`, …).

### `GET /v1/shipments/{id}`

Same response shape.

### `POST /v1/shipments/{id}/cancel`

```json
{ "reason": "cancelled_by_platform" }
```

### `POST /v1/quotes`

Required before payment when a cook uses partner delivery. Accepts the same order, pickup, and drop fields as shipment creation and must return `{ "serviceable": true, "deliveryPaise": 4250 }`. Return `serviceable: false` for an unavailable route; missing/invalid prices are rejected.

## Webhook: `POST /webhooks/logistics`

Public HTTPS URL on the API, e.g. `https://<api>/webhooks/logistics`.

### Auth (production)

1. Header `X-Logistics-Secret: <LOGISTICS_WEBHOOK_SECRET>` **or**
2. Header `X-Logistics-Signature: <hex hmac-sha256 of raw body>` using `LOGISTICS_WEBHOOK_HMAC_SECRET` (or the shared secret).

### Body (either style)

LocalMeals:

```json
{ "partnerShipmentId": "SF-…", "status": "ASSIGNED" }
```

Vendor-ish aliases:

```json
{ "shipment_id": "SF-…", "event": "picked_up" }
```

Shadowfax callback (point SFX at this URL, or forward via a proxy that adds the configured secret header):

```json
{ "sfx_order_id": 7788, "client_order_id": "LM-…", "order_status": "ALLOTTED", "track_url": "https://…" }
```

The endpoint validates and durably stores authenticated callbacks, then responds HTTP 200; it does not wait for state changes. The worker retries stored receipts and polls active shipments every five minutes if callbacks are missed. Numeric `sfx_order_id` and `track_url` are supported.

`ACCEPTED` and `ALLOTTED` do not mean the meal has been picked up. Only carrier `DISPATCHED` (or a mapped pickup status) advances the order to `DISPATCHED`; only carrier `DELIVERED` advances it to `DELIVERED`. A cook cannot manually mark a partner delivery dispatched or delivered.

### Curl smoke

```bash
curl -sS -X POST "$API_URL/webhooks/logistics" \
  -H "Content-Type: application/json" \
  -H "X-Logistics-Secret: $LOGISTICS_WEBHOOK_SECRET" \
  -d '{"partnerShipmentId":"shp_mock_demo","status":"ASSIGNED"}'
```

## Enable in product (checklist)

1. Apply pending database migrations, including `0041_webhook_recovery` and `0042_partner_logistics_reconciliation`.
2. Admin → Features → **Partner delivery** ON.  
3. Admin → Cooks → kitchen **Delivery mode = Partner rider**.  
4. Set env: mock **or** native Shadowfax / HTTP gateway + webhook secret.
5. Redeploy API.  
6. Paid **delivery** order → Pack → Dispatch → **Finding rider**.  
7. Carrier pickup callback/poll → on the way; carrier delivery callback/poll → Delivered.

## Wiring a real vendor (Shadowfax / Porter)

**Shadowfax** is implemented natively in `@localmeals/adapters` (`ShadowfaxLogisticsProvider`). **Porter / Borzo** still use a thin HTTP gateway ↔ `/v1/shipments` until a native client exists. All partners should land status updates on `POST /webhooks/logistics` (+ secret/HMAC).

Public Shadowfax docs do **not** list a setup/API-access fee. Staging credentials come by email; staging orders do not trigger real pickups. You pay on **live** deliveries under commercial rates (not published on the developer site).

### Shadowfax Hyperlocal Marketplace — step by step

Official: [Onboarding](https://developer.shadowfax.in/docs/hyperlocal/marketplace/onboarding) · [Quickstart](https://developer.shadowfax.in/docs/hyperlocal/marketplace/quickstart) · [FAQ](https://developer.shadowfax.in/docs/hyperlocal/marketplace/faq)

#### Phase A — Get into onboarding

1. Open the Hyperlocal Marketplace onboarding docs (link above).
2. Trigger the credential email through your Shadowfax partner channel (SFX 360 / integration POC / existing commercial relationship). There is **no** self-serve “Create API key” on the developer site; docs assume the email pipeline.
3. Wait for the **automated email**: staging credentials, Postman collection, docs links.
4. Save from the email:
   - API token **and/or** `client_id` + `client_secret`
   - Staging base URL: `https://hlbackend.staging.shadowfax.in`
   - Any `client_code` they assign

Onboarding does **not** say “contact sales.” Credentials are shared by Shadowfax via automated email / their team. How you enter that pipeline is outside the public docs.

#### Phase B — Prove staging (Postman optional)

Prefer Postman first if you want to validate credentials before touching Cloud Run:

1. **Auth** — `Authorization: Token <api_token>`, or OAuth `POST /oauth/token/` → Bearer.
2. **Serviceability** — `PUT /api/v1/order-serviceability/` with pickup/drop lat-lng.
3. **Place order** — `POST /api/v2/orders/` soon after a successful serviceability check. Save `sfx_order_id`.
4. **Status / cancel** — status GET + cancel PUT as in the Quickstart.

LocalMeals already performs the same calls via `ShadowfaxLogisticsProvider` (serviceability → place → status / cancel).

#### Phase C — Wire LocalMeals (staging)

1. Apply pending database migrations, including `0041_webhook_recovery` and `0042_partner_logistics_reconciliation`.
2. Ensure pilot cook has **lat/lng** and customer addresses have **lat/lng** (Shadowfax rejects missing coords).
3. Set API env:

```bash
MOCK_LOGISTICS=false
LOGISTICS_PROVIDER=shadowfax
SHADOWFAX_CLIENT_CODE=<from email>
SHADOWFAX_API_TOKEN=<from email>
# SHADOWFAX_BASE_URL=https://hlbackend.staging.shadowfax.in
# SHADOWFAX_DEFAULT_CITY=Chennai
LOGISTICS_WEBHOOK_SECRET=<long-random>
```

4. Redeploy **api**.
5. Admin → Features → **Partner delivery** ON (keep OFF in prod until pilot).
6. Admin → Cooks → one pilot kitchen → **Delivery mode = Partner rider**.
7. Place a paid **delivery** order → Pack → Dispatch → expect **Finding rider** + `partnerShipmentId` (= `sfx_order_id`).
8. Share callback URL `https://<api>/webhooks/logistics` with Shadowfax (ask them to send `sfx_order_id` + `order_status`; add `X-Logistics-Secret` via their custom headers if supported, or put a tiny proxy in front). Smoke:

```bash
curl -sS -X POST "$API_URL/webhooks/logistics" \
  -H "Content-Type: application/json" \
  -H "X-Logistics-Secret: $LOGISTICS_WEBHOOK_SECRET" \
  -d '{"sfx_order_id":"<id-from-dispatch>","order_status":"ALLOTTED"}'
```

Confirm a paid `PACKED` order is claimed before any carrier call; ambiguous creation is held for manual reconciliation and never blindly recreated. `ALLOTTED` only stores assignment/tracking; provider `DISPATCHED` confirms pickup; `DELIVERED` is provider-confirmed. Failed callbacks are retained for worker retry; missed callbacks are reconciled via status polling.

Until credentials and an audited pickup/delivery test exist, keep partner delivery disabled. Mock mode is for local testing only.

#### Phase D — Production

1. Finish staging checklist with Shadowfax.
2. Ask them for **production credentials** + IP whitelist for Cloud Run egress if required.
3. Share prod callback URL(s) and preferred auth headers for webhooks.
4. Set `NODE_ENV=production` (uses `https://api.shadowfax.in` unless `SHADOWFAX_BASE_URL` overrides) + prod secrets; redeploy **api**.
5. Smoke one live order on a single PARTNER cook in one pin, then expand.

### Porter (backup partner) — step by step

Use Porter when Shadowfax is delayed, unavailable in a pin, or you want a second carrier behind the same LocalMeals gateway. Same architecture: **thin gateway** ↔ LocalMeals `/v1/shipments`; swap only the vendor client + `LOGISTICS_PROVIDER=porter`.

**Fit for LocalMeals lunch pin**

| Topic | What we know publicly |
|-------|------------------------|
| Product | Porter Enterprise / API integrations — on-demand **2-wheeler** hyperlocal (API is 2W-only today; other vehicles later) |
| Coverage | App ~21+ cities (incl. **Chennai**); API advertised across fewer cities (~16) — confirm your pin with Porter before promising PARTNER |
| Auth / keys | **Not self-serve.** Enterprise account + API key from Porter’s team / relationship manager |
| Ops model | Prepaid wallet on Enterprise; webhooks + live tracking + transport auth |
| Contact | [porter.in/api-integrations](https://porter.in/api-integrations) · [porter.in/enterprise](https://porter.in/enterprise) · `help@porter.in` / `help@theporter.in` · `+91 80 4410 4410` |

Third-party summaries (ClickPost / community SDKs) describe quote → create → track → cancel against `https://api.porter.in` with an `APIKey`. Treat those as hints until Porter emails you official docs/Postman — **do not hardcode paths from unofficial SDKs into production**.

#### Phase A — Enterprise + API access

1. Request **Porter Enterprise** (they quote ~**1 business day** to activate).
2. Ask explicitly for **API / HLD integration** (2-wheeler): sandbox or staging credentials, Postman/OpenAPI, webhook event list, city/pin serviceability rules.
3. Save: `APIKey` (or equivalent), base URL(s), webhook signing details, wallet / billing contact.
4. Confirm your pilot kitchen address is inside **API** coverage (not only app coverage).

#### Phase B — Prove API (outside LocalMeals)

With Porter’s collection / docs:

1. **Auth** — API key header as they specify (often `APIKey` / Bearer — follow their email).
2. **Quote / serviceability** — fare or can-serve check for kitchen → customer lat-lng (lunch-window distances).
3. **Create order** — unique `request_id` / external id = LocalMeals order code later; save Porter order id.
4. **Track** — poll status; note tracking URL if returned.
5. **Cancel** — cancel a test order.
6. **Webhooks** — register a staging URL; confirm events (third parties mention Accepted / Live / Ended / Cancelled — use Porter’s real enum).

#### Phase C — Gateway mapping

| LocalMeals | Porter gateway |
|------------|----------------|
| `POST /v1/shipments` | Quote (optional) → create order; return `{ shipmentId, status, trackingUrl }` |
| `GET /v1/shipments/{id}` | Track → map to `CREATED` / `ASSIGNED` / `PICKED_UP` / `DELIVERED` / `FAILED` |
| `POST /v1/shipments/{id}/cancel` | Porter cancel |
| Porter webhooks | Normalize → `POST /webhooks/logistics` + secret/HMAC |

Suggested map (adjust to Porter’s real statuses): accepted/allotted → `ASSIGNED`; live/picked/out-for-delivery → `PICKED_UP`; ended/completed → `DELIVERED`; cancelled/failed → `FAILED`.

#### Phase D — Wire LocalMeals (staging)

Same as Shadowfax Phase D, with:

```bash
MOCK_LOGISTICS=false
LOGISTICS_PROVIDER=porter
LOGISTICS_API_BASE_URL=https://your-gateway.example.com
LOGISTICS_API_KEY=<gateway-key-if-any>
LOGISTICS_WEBHOOK_SECRET=<long-random>
```

One PARTNER cook → Pack → Dispatch → webhook smoke → confirm state machine.

#### Phase E — Production

1. Porter enables prod API after staging sign-off (and wallet funded if required).
2. Point gateway at prod base URL + prod key; share prod callback URL.
3. Update LocalMeals prod `LOGISTICS_*`; redeploy **api**.
4. One live smoke order in one pin, then expand.

**Fallback while API is pending:** book riders manually in the Porter app / Enterprise dashboard. Do not mark the LocalMeals partner order delivered manually; use an audited provider status or operator recovery.

### Borzo (optional third option — public test API)

If you want a partner with **published** Business API docs and a self-serve test cabinet: [Borzo Business API (India)](https://borzodelivery.com/in/business-api/doc).

1. Register at `apitest.borzodelivery.com` (SMS issues → `api.in@borzodelivery.com`).
2. Test base: `https://robotapitest-in.borzodelivery.com/api/business/1.8` — header `X-DV-Auth-Token` from personal cabinet.
3. Methods: `calculate-order` → `create-order` → track / cancel; notifications for status changes.
4. After test works, email `api.in@borzodelivery.com` for production (`https://robot-in.borzodelivery.com/api/business/1.8`).
5. Same thin gateway ↔ LocalMeals contract; `LOGISTICS_PROVIDER=borzo` (name only — still HTTP against your gateway).

Confirm Borzo covers your pin and lunch SLA before treating it as a primary backup. Prefer **Porter** first as the named LocalMeals MVP-2 alternative to Shadowfax.

### Multi-vendor ops note

Gateway can route by pin/cook later; LocalMeals stays on one `LOGISTICS_API_BASE_URL`. Until then, pick **one** live vendor per environment.

## Ops notes

- Pickup orders never create partner shipments.  
- `ASSIGNING_RIDER` without a shipment ID or a `LOGISTICS_EXCEPTION` requires operator reconciliation using the carrier dashboard and `client_order_id`; do not dispatch a second shipment blindly.
- Refunds attempt carrier cancellation; cancellation failures or a missing carrier ID raise an operations alert.
- Failed partner runs → `LOGISTICS_EXCEPTION` (refund / admin ticket as today).  
- Tracking URL is stored on `orders.partner_tracking_url` when the vendor returns one.

## Related

- [MVP2.md](./MVP2.md) — feature status  
- [ROADMAP.md](./ROADMAP.md) — town logistics  
- [API.md](./API.md) — route list  
- [RUNBOOK.md](./RUNBOOK.md) — incidents  
