-- Run after the dual-target readers have been deployed, before enabling models.
ALTER TABLE "Invocation" ADD CONSTRAINT "Invocation_one_target"
  CHECK (("agentId" IS NULL) <> ("modelId" IS NULL)) NOT VALID;
ALTER TABLE "Invocation" VALIDATE CONSTRAINT "Invocation_one_target";
ALTER TABLE "Invocation" ALTER COLUMN "agentId" DROP NOT NULL;
