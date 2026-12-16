// NEXORA load test (k6) — read-mostly smoke/load profile.
//
//   k6 run load-tests/k6.js
//   BASE_URL=https://<api>.vercel.app/api k6 run load-tests/k6.js
//   VUS=20 DURATION=2m AI_ASK=1 k6 run load-tests/k6.js
//
// Defaults target a LOCAL API with the demo seed (SEED_DEMO=true).
// Against the public demo: keep VUS low (free-tier serverless + Neon),
// expect cold starts, and NEVER enable order creation there — this
// script deliberately performs no writes except login (and the
// optional AI ask, which spends Gemini quota + counts against the
// per-user AI rate limit, hence off by default).
//
// Concurrency notes (what this does / does not prove):
// - Stock race: order creation deducts stock atomically in one
//   transaction; parallel orders for the last unit must yield exactly
//   one success and clean 400s for the rest. That needs a dedicated
//   write scenario against a throwaway org with known stock — not run
//   here because it mutates data. See load-tests/README.md.
// - Idempotency: replaying POST /orders with the same idempotencyKey
//   must return the same order without double-decrementing; same
//   caveat (write scenario, throwaway org only).
import http from 'k6/http';
import { check, group, sleep } from 'k6';
import { Trend } from 'k6/metrics';

const BASE = (__ENV.BASE_URL || 'http://localhost:4000/api').replace(/\/$/, '');
const EMAIL = __ENV.DEMO_EMAIL || 'demo@nexora.local';
const PASSWORD = __ENV.DEMO_PASSWORD || 'Demo1234!';
const AI_ASK = __ENV.AI_ASK === '1';

const dashboardMs = new Trend('dashboard_ms', true);
const productsMs = new Trend('products_ms', true);

export const options = {
  scenarios: {
    read_load: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '30s', target: Number(__ENV.VUS || 10) },
        { duration: __ENV.DURATION || '1m', target: Number(__ENV.VUS || 10) },
        { duration: '15s', target: 0 },
      ],
      gracefulRampDown: '10s',
    },
  },
  thresholds: {
    // Tune per environment: serverless cold starts will break p95 on
    // the first requests — warm up with one manual request first.
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<800', 'p(99)<2000'],
    dashboard_ms: ['p(95)<800'],
    products_ms: ['p(95)<800'],
    checks: ['rate>0.99'],
  },
};

// Login once for the whole run (auth is rate-limited per IP/account;
// logging in per iteration would measure the limiter, not the API).
export function setup() {
  const health = http.get(`${BASE}/health`);
  check(health, { 'health 200': (r) => r.status === 200 });

  const login = http.post(
    `${BASE}/auth/login`,
    JSON.stringify({ email: EMAIL, password: PASSWORD }),
    { headers: { 'Content-Type': 'application/json' } },
  );
  check(login, { 'login 200/201': (r) => r.status === 200 || r.status === 201 });
  const token = login.json('accessToken');
  if (!token) {
    throw new Error(
      `login failed (${login.status}): is the demo seed enabled (SEED_DEMO=true)?`,
    );
  }
  return { token };
}

export default function (data) {
  const headers = {
    Authorization: `Bearer ${data.token}`,
    'Content-Type': 'application/json',
  };

  group('dashboard', () => {
    const res = http.get(`${BASE}/dashboard/summary`, { headers });
    dashboardMs.add(res.timings.duration);
    check(res, { 'dashboard 200': (r) => r.status === 200 });
  });

  group('products', () => {
    const res = http.get(`${BASE}/products`, { headers });
    productsMs.add(res.timings.duration);
    check(res, {
      'products 200': (r) => r.status === 200,
      'products is a list': (r) => Array.isArray(r.json()),
    });
  });

  if (AI_ASK) {
    group('ai ask (opt-in, spends quota)', () => {
      const res = http.post(
        `${BASE}/ai/ask`,
        JSON.stringify({ question: 'How many products do we have?' }),
        { headers },
      );
      // 429 = per-user AI rate limit doing its job under load.
      check(res, { 'ai 200 or 429': (r) => r.status === 200 || r.status === 429 });
    });
  }

  sleep(1);
}
