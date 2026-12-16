-- NEXORA hardening (local, post-v0.6.4):
--
-- 1. SalesOrder."idempotencyHash": SHA-256 of the canonical create
--    payload (customer, merged items, warehouse, promo code). A
--    replayed idempotencyKey whose payload hashes differently is
--    rejected (409) instead of silently returning the original
--    order. Nullable: orders created before this column have no
--    hash and fall back to a content comparison against the stored
--    order (customer/items/warehouse/promo presence) in the service.
ALTER TABLE "SalesOrder" ADD COLUMN "idempotencyHash" TEXT;

-- 2. "AiUsageLimit": generic fixed-window counters for AI quota
--    scopes beyond the per-user minute limit ("AiRateLimit"):
--    per-organization per-minute and one global per-day cap.
--    Identity/infra table like "AiRateLimit": no RLS policy (the
--    global counter is cross-organization by nature; keys are
--    scope strings, never tenant data). Operational state only:
--    never included in organization backups.
CREATE TABLE "AiUsageLimit" (
    "key" TEXT NOT NULL,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AiUsageLimit_pkey" PRIMARY KEY ("key")
);

CREATE INDEX "AiUsageLimit_windowStart_idx" ON "AiUsageLimit"("windowStart");
