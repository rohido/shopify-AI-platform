-- CreateEnum
CREATE TYPE "AiTask" AS ENUM ('ISSUE_EXPLANATION', 'ISSUE_GROUPING', 'EXECUTIVE_SUMMARY', 'CONTENT_QUALITY', 'LINK_SUGGESTIONS', 'DESCRIPTION_SUGGESTIONS', 'VISUAL_DIFF', 'UX_REVIEW');

-- CreateEnum
CREATE TYPE "AiCallStatus" AS ENUM ('RESERVED', 'SUCCEEDED', 'FAILED', 'CACHED');

-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "ai_monthly_budget_cents" INTEGER;

-- CreateTable
CREATE TABLE "ai_calls" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "project_id" UUID,
    "test_run_id" UUID,
    "task" "AiTask" NOT NULL,
    "model" TEXT NOT NULL,
    "status" "AiCallStatus" NOT NULL,
    "input_tokens" INTEGER NOT NULL DEFAULT 0,
    "cached_input_tokens" INTEGER NOT NULL DEFAULT 0,
    "output_tokens" INTEGER NOT NULL DEFAULT 0,
    "cost_micro_usd" INTEGER NOT NULL,
    "error" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_calls_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_results" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "cache_key" TEXT NOT NULL,
    "task" "AiTask" NOT NULL,
    "data" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ai_results_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ai_calls_organization_id_created_at_idx" ON "ai_calls"("organization_id", "created_at");

-- CreateIndex
CREATE INDEX "ai_calls_test_run_id_idx" ON "ai_calls"("test_run_id");

-- CreateIndex
CREATE UNIQUE INDEX "ai_results_organization_id_cache_key_key" ON "ai_results"("organization_id", "cache_key");

-- AddForeignKey
ALTER TABLE "ai_calls" ADD CONSTRAINT "ai_calls_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_calls" ADD CONSTRAINT "ai_calls_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_calls" ADD CONSTRAINT "ai_calls_test_run_id_fkey" FOREIGN KEY ("test_run_id") REFERENCES "test_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_results" ADD CONSTRAINT "ai_results_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
