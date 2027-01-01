-- CreateEnum
CREATE TYPE "SettlementState" AS ENUM ('RESERVED', 'REVIEW', 'RELEASED', 'SETTLED', 'DECLINED');

-- AlterTable
ALTER TABLE "Invocation" ADD COLUMN     "collector" TEXT,
ADD COLUMN     "dedupeKey" TEXT,
ADD COLUMN     "fingerprint" TEXT,
ADD COLUMN     "finishedAt" TIMESTAMP(3),
ADD COLUMN     "modelId" TEXT,
ADD COLUMN     "priceRef" TEXT,
ADD COLUMN     "quotedUsd" DECIMAL(14,6),
ADD COLUMN     "source" TEXT NOT NULL DEFAULT 'api',
ADD COLUMN     "streaming" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "GatewayModel" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "contextTokens" INTEGER NOT NULL,
    "maxOutputTokens" INTEGER NOT NULL,
    "streaming" BOOLEAN NOT NULL DEFAULT false,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GatewayModel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PriceRevision" (
    "id" TEXT NOT NULL,
    "modelId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "inputUsd" DECIMAL(14,6) NOT NULL,
    "outputUsd" DECIMAL(14,6) NOT NULL,
    "effectiveAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PriceRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderRoute" (
    "id" TEXT NOT NULL,
    "revisionId" TEXT NOT NULL,
    "alias" TEXT NOT NULL,
    "binding" TEXT NOT NULL,
    "region" TEXT NOT NULL,
    "upstreamModel" TEXT NOT NULL,
    "inputCostUsd" DECIMAL(14,6) NOT NULL,
    "outputCostUsd" DECIMAL(14,6) NOT NULL,
    "tokenField" TEXT NOT NULL DEFAULT 'max_tokens',

    CONSTRAINT "ProviderRoute_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RouteAttempt" (
    "id" TEXT NOT NULL,
    "invocationId" TEXT NOT NULL,
    "routeId" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL DEFAULT 1,
    "upstreamRef" TEXT,
    "reportedCostUsd" DECIMAL(20,12),
    "firstByteMs" INTEGER,
    "latencyMs" INTEGER,
    "errorCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RouteAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UsageRecord" (
    "invocationId" TEXT NOT NULL,
    "inputTokens" INTEGER NOT NULL,
    "outputTokens" INTEGER NOT NULL,
    "verified" BOOLEAN NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'provider',

    CONSTRAINT "UsageRecord_pkey" PRIMARY KEY ("invocationId")
);

-- CreateTable
CREATE TABLE "Settlement" (
    "invocationId" TEXT NOT NULL,
    "revisionId" TEXT NOT NULL,
    "holdId" TEXT,
    "state" "SettlementState" NOT NULL,
    "deadline" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Settlement_pkey" PRIMARY KEY ("invocationId")
);

-- CreateIndex
CREATE UNIQUE INDEX "GatewayModel_slug_key" ON "GatewayModel"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "PriceRevision_modelId_version_key" ON "PriceRevision"("modelId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderRoute_revisionId_key" ON "ProviderRoute"("revisionId");

-- CreateIndex
CREATE INDEX "RouteAttempt_createdAt_idx" ON "RouteAttempt"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "RouteAttempt_invocationId_sequence_key" ON "RouteAttempt"("invocationId", "sequence");

-- CreateIndex
CREATE UNIQUE INDEX "Settlement_holdId_key" ON "Settlement"("holdId");

-- CreateIndex
CREATE INDEX "Settlement_state_deadline_idx" ON "Settlement"("state", "deadline");

-- CreateIndex
CREATE UNIQUE INDEX "Invocation_dedupeKey_key" ON "Invocation"("dedupeKey");

-- CreateIndex
CREATE INDEX "Invocation_modelId_createdAt_idx" ON "Invocation"("modelId", "createdAt");

-- CreateIndex
CREATE INDEX "Invocation_userId_createdAt_id_idx" ON "Invocation"("userId", "createdAt", "id");

-- AddForeignKey
ALTER TABLE "Invocation" ADD CONSTRAINT "Invocation_modelId_fkey" FOREIGN KEY ("modelId") REFERENCES "GatewayModel"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PriceRevision" ADD CONSTRAINT "PriceRevision_modelId_fkey" FOREIGN KEY ("modelId") REFERENCES "GatewayModel"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProviderRoute" ADD CONSTRAINT "ProviderRoute_revisionId_fkey" FOREIGN KEY ("revisionId") REFERENCES "PriceRevision"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RouteAttempt" ADD CONSTRAINT "RouteAttempt_invocationId_fkey" FOREIGN KEY ("invocationId") REFERENCES "Invocation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RouteAttempt" ADD CONSTRAINT "RouteAttempt_routeId_fkey" FOREIGN KEY ("routeId") REFERENCES "ProviderRoute"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UsageRecord" ADD CONSTRAINT "UsageRecord_invocationId_fkey" FOREIGN KEY ("invocationId") REFERENCES "Invocation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Settlement" ADD CONSTRAINT "Settlement_invocationId_fkey" FOREIGN KEY ("invocationId") REFERENCES "Invocation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Settlement" ADD CONSTRAINT "Settlement_revisionId_fkey" FOREIGN KEY ("revisionId") REFERENCES "PriceRevision"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
