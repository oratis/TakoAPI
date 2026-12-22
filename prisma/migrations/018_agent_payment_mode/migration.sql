-- CreateEnum
CREATE TYPE "PaymentMode" AS ENUM ('PLATFORM', 'UPSTREAM_X402');

-- AlterTable
ALTER TABLE "Agent" ADD COLUMN     "paymentMode" "PaymentMode" NOT NULL DEFAULT 'PLATFORM';

