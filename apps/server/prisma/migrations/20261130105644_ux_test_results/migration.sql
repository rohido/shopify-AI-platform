-- CreateEnum
CREATE TYPE "UxTestStatus" AS ENUM ('PASSED', 'FAILED', 'SKIPPED', 'ERRORED');

-- CreateTable
CREATE TABLE "ux_test_results" (
    "id" UUID NOT NULL,
    "test_run_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "test_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "viewport" TEXT NOT NULL,
    "status" "UxTestStatus" NOT NULL,
    "preconditions" TEXT NOT NULL,
    "page_url" TEXT,
    "target" TEXT,
    "action" TEXT NOT NULL,
    "expected" TEXT NOT NULL,
    "actual" TEXT NOT NULL,
    "failure_reason" TEXT,
    "duration_ms" INTEGER NOT NULL,
    "screenshot_key" TEXT,
    "details" TEXT[],
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ux_test_results_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ux_test_results_test_run_id_test_id_viewport_key" ON "ux_test_results"("test_run_id", "test_id", "viewport");

-- AddForeignKey
ALTER TABLE "ux_test_results" ADD CONSTRAINT "ux_test_results_test_run_id_fkey" FOREIGN KEY ("test_run_id") REFERENCES "test_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
