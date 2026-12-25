-- CreateEnum
CREATE TYPE "A2AVersion" AS ENUM ('V0_3', 'V1_0');

-- AlterTable
ALTER TABLE "Agent" ADD COLUMN     "a2aVersion" "A2AVersion" NOT NULL DEFAULT 'V0_3';
