-- CreateEnum
CREATE TYPE "PaymentRail" AS ENUM ('PAYPAL', 'COINBASE_CHECKOUT');

-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('CREATED', 'PENDING', 'SETTLED', 'FAILED', 'EXPIRED', 'REFUNDED');

-- CreateEnum
CREATE TYPE "PaymentRefundStatus" AS ENUM ('REQUESTED', 'PENDING', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "X402Status" AS ENUM ('CLAIMED', 'PENDING', 'SETTLED', 'VOID', 'FAILED');

-- CreateTable
CREATE TABLE "PaymentIntent" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "rail" "PaymentRail" NOT NULL,
    "providerRef" TEXT,
    "amountUsd" DECIMAL(14,6) NOT NULL,
    "feeUsd" DECIMAL(14,6) NOT NULL DEFAULT 0,
    "asset" TEXT,
    "network" TEXT,
    "txHash" TEXT,
    "status" "PaymentStatus" NOT NULL DEFAULT 'CREATED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "settledAt" TIMESTAMP(3),
    "refundStatus" "PaymentRefundStatus",
    "refundedUsd" DECIMAL(14,6) NOT NULL DEFAULT 0,
    "refundKey" TEXT,
    "refundAttempts" INTEGER NOT NULL DEFAULT 0,
    "refundRequestedAt" TIMESTAMP(3),
    "refundRef" TEXT,
    "refundTxHash" TEXT,

    CONSTRAINT "PaymentIntent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "X402Payment" (
    "id" TEXT NOT NULL,
    "network" TEXT NOT NULL,
    "asset" TEXT NOT NULL,
    "payer" TEXT NOT NULL,
    "nonce" TEXT NOT NULL,
    "payTo" TEXT NOT NULL,
    "amountUsd" DECIMAL(14,6) NOT NULL,
    "agentId" TEXT NOT NULL,
    "invocationId" TEXT,
    "userId" TEXT,
    "txHash" TEXT,
    "errorReason" TEXT,
    "status" "X402Status" NOT NULL DEFAULT 'CLAIMED',
    "validBefore" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "settledAt" TIMESTAMP(3),

    CONSTRAINT "X402Payment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PaymentIntent_status_createdAt_idx" ON "PaymentIntent"("status", "createdAt");

-- CreateIndex
CREATE INDEX "PaymentIntent_userId_createdAt_idx" ON "PaymentIntent"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "PaymentIntent_refundStatus_idx" ON "PaymentIntent"("refundStatus");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentIntent_rail_providerRef_key" ON "PaymentIntent"("rail", "providerRef");

-- CreateIndex
CREATE UNIQUE INDEX "X402Payment_invocationId_key" ON "X402Payment"("invocationId");

-- CreateIndex
CREATE INDEX "X402Payment_status_createdAt_idx" ON "X402Payment"("status", "createdAt");

-- CreateIndex
CREATE INDEX "X402Payment_agentId_createdAt_idx" ON "X402Payment"("agentId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "X402Payment_network_asset_payer_nonce_key" ON "X402Payment"("network", "asset", "payer", "nonce");

-- AddForeignKey
ALTER TABLE "PaymentIntent" ADD CONSTRAINT "PaymentIntent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Invocation before Agent: a gateway call locks them in that order.
-- AddForeignKey
ALTER TABLE "X402Payment" ADD CONSTRAINT "X402Payment_invocationId_fkey" FOREIGN KEY ("invocationId") REFERENCES "Invocation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "X402Payment" ADD CONSTRAINT "X402Payment_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
