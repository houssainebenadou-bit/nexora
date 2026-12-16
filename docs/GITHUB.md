# Publishing NEXORA on GitHub — preparation notes

Nothing here has been published yet. This file is the ready-to-use metadata
and checklist for the day the owner decides to create the repository.

## Proposed repository

| Field | Value |
| --- | --- |
| Repository name | `nexora` |
| Description (About) | NEXORA — multi-organization enterprise operations platform: multi-warehouse inventory, procurement, sales, Moroccan invoicing (TVA/PDF), margin reports, smart alerts, audit log, RBAC, FR/EN dark PWA, optional Gemini copilot. Next.js + NestJS + PostgreSQL + FastAPI. |
| Website | https://nexora-demo-omega.vercel.app |
| License | MIT (see `LICENSE`, already in the tree) |
| Visibility | Owner's choice at creation time (see checklist) |

The description above is under GitHub's 350-character limit.

### Topics

```
erp
inventory-management
sales-orders
multi-tenant
rbac
nestjs
nextjs
fastapi
postgresql
prisma
typescript
gemini
docker
csv-import
invoicing
procurement
pwa
enterprise-software
```

## Pre-publish checklist

- [ ] **First real run + screenshots.** Run `docker compose up --build` on a
      clean machine, log in with the demo account, and take real screenshots
      (dashboard, inventory, sales order, copilot). Add them to the README
      only after they exist — no placeholder or stock images.
- [x] **Secrets sweep.** Confirm no `.env`, API key, token or real password
      is in the tree or in git history (`git log -p` / a scanner such as
      gitleaks). Only `.env.example` with placeholder values ships.
- [ ] **Demo seed stays local-only.** The seeded demo login
      (`demo@nexora.local`, only created when `SEED_DEMO=true`) is documented
      as local-demo-only in the README. Before any real deployment:
      set `SEED_DEMO=false`, change `JWT_SECRET`, `POSTGRES_PASSWORD` and
      `AI_INTERNAL_TOKEN`, and set `COOKIE_SECURE=true` behind HTTPS.
- [x] **Choose visibility.** Public (owner decision, 2026-12-16). Public makes the MIT license and topics
      meaningful; private is fine while the project is still being shown
      around. Decide before the first push — flipping later does not undo
      clones/forks.
- [ ] **CI green on the first push.** `.github/workflows/ci.yml` runs API
      tests + build, web build, and AI-service tests. Check the first run;
      Prisma engine downloads need network, which GitHub runners have.
- [ ] **Branch protection (optional).** Require the CI checks on `main`
      once the repo is public and contributions are expected.
- [ ] **Tag the release.** Create tag `v0.5.0` with the release notes below.

## Release notes draft — v0.4.0

> **NEXORA v0.4.0 — delivery notes, lots/expiry, treasury, live-demo ready**
>
> NEXORA is a multi-organization enterprise operations platform
> (Next.js web, NestJS + Prisma + PostgreSQL API, FastAPI AI service,
> Docker Compose stack).
>
> **New in this release**
>
> - **Auth, RBAC, multi-organization tenancy** — registration/login,
>   short-lived access tokens, rotating refresh token in an httpOnly
>   cookie, role-based permissions, and tenant isolation on every query.
> - **Inventory** — products with categories, reorder levels, archiving,
>   atomic concurrency-safe stock movements with a full movement ledger.
> - **Customers & sales orders** — order lifecycle with atomic stock
>   reservation/deduction and idempotent confirmation, so retries never
>   double-decrement stock.
> - **CSV import/export** for products and customers.
> - **Dashboard charts** over live operational data.
> - **FR/EN dark UI** — French by default, English switchable.
> - **Optional Gemini AI copilot** — answers only from a tenant-scoped
>   summary built by the API; without a `GEMINI_API_KEY` it honestly
>   reports "not configured" instead of faking answers.
> - **Moroccan invoicing** — sequential FAC-YYYY-NNNN numbers, HT/TVA/TTC
>   per line at Moroccan TVA rates, ICE/IF/RC snapshots, PDF download.
> - **Procurement** — suppliers, purchase orders, four-eyes approval,
>   partial receiving, weighted-average cost.
> - **Multi-warehouse stock** — levels per warehouse, transfers, counts.
> - **Smart alerts, margin reporting, audit log, full JSON backup/restore.**
> - **Installable PWA** — offline fallback; API traffic is never cached.
>
> **Getting started:** `cp .env.example .env && docker compose up --build`,
> then open http://localhost:3000 (demo login in the README, local only).
>
> **Honest limits:** no password reset or email verification yet, in-memory
> rate limiting (single-instance assumption), AI answers are only as good
> as the summary the API builds. See `docs/ROADMAP.md`.
