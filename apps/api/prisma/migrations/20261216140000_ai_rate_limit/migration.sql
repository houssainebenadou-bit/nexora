-- NEXORA v0.5.1 security fixes (item 3): DB-backed AI copilot rate
-- limit, shared across API instances (was in-memory per instance).
-- Hand-written to match prisma/schema.prisma exactly.

-- CreateTable
CREATE TABLE "AiRateLimit" (
    "userId" TEXT NOT NULL,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AiRateLimit_pkey" PRIMARY KEY ("userId")
);

-- CreateIndex
CREATE INDEX "AiRateLimit_windowStart_idx" ON "AiRateLimit"("windowStart");

-- AddForeignKey
ALTER TABLE "AiRateLimit" ADD CONSTRAINT "AiRateLimit_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
