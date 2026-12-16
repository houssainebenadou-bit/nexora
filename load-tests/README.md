# Load tests (k6)

Read-mostly load profile for the NEXORA API: demo login (once, in
`setup()`), then dashboard summary + product list per iteration, with
an optional AI ask. No business writes are performed.

## Run locally (recommended)

```bash
# 1. Start the stack with the demo seed (see repo README), API on :4000
# 2. Install k6: https://grafana.com/docs/k6/latest/set-up/install-k6/
k6 run load-tests/k6.js

# Heavier / longer:
VUS=25 DURATION=3m k6 run load-tests/k6.js

# Include the AI copilot (spends Gemini quota, hits the per-user AI
# rate limit — expect some 429s, which the script accepts):
AI_ASK=1 VUS=3 k6 run load-tests/k6.js
```

Environment variables: `BASE_URL` (default `http://localhost:4000/api`),
`DEMO_EMAIL` / `DEMO_PASSWORD` (default the seeded demo account),
`VUS`, `DURATION`, `AI_ASK=1`.

## Against the public demo

```bash
BASE_URL=https://nexora-demo-api-black.vercel.app/api VUS=5 DURATION=30s \
  k6 run load-tests/k6.js
```

Caveats: free-tier serverless (cold starts skew p95/p99 — warm up with
one manual request first), Neon free tier connection limits, shared
demo data. Treat demo numbers as a smoke check, never as capacity
figures. Do not run write scenarios against the demo.

## Thresholds

`http_req_failed < 1%`, overall `p95 < 800ms`, `p99 < 2000ms`,
dashboard/products `p95 < 800ms`, checks `> 99%`. A threshold breach
makes k6 exit non-zero, so this can gate a staging deploy — it is
**not** wired into CI (no database/demo seed there, and shared CI
runners make latency numbers meaningless).

## Concurrency scenarios NOT covered here (by design)

These mutate data, so they belong in a throwaway organization on a
local/staging database with known stock, run manually:

1. **Stock race** — product with stock = 1, fire N parallel
   `POST /orders` for quantity 1 (distinct idempotency keys).
   Expected: exactly one `201`, the rest clean `400` insufficient
   stock, final stock `0`, exactly one stock-movement ledger row.
   (Order creation is one transaction with atomic decrement; unit
   tests cover the logic, this proves it under real parallelism.)
2. **Idempotency replay** — same `POST /orders` body + same
   `idempotencyKey` sent twice (also in parallel). Expected: same
   order id returned, stock decremented once. This is the property
   the offline queue relies on when replaying after a lost response.
3. **Invoice numbering** — parallel invoice creation from distinct
   orders must produce unique sequential `FAC-YYYY-NNNN` numbers
   with no duplicates (counter row locked in the transaction).

Sketch for (1) with k6: register a fresh org in `setup()`, create a
customer + product with stock 1 via the API, then a `per-vu-iterations`
scenario where each VU posts one order; assert exactly one success via
a counter metric. Keep it out of the default script so the default run
stays safe against any environment.
