-- CreateEnum
CREATE TYPE "LinkSuggestionStatus" AS ENUM ('OPEN', 'ACCEPTED', 'DISMISSED');

-- CreateTable
CREATE TABLE "link_suggestions" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "test_run_id" UUID,
    "source_kind" TEXT NOT NULL,
    "source_external_id" TEXT NOT NULL,
    "source_title" TEXT NOT NULL,
    "source_path" TEXT NOT NULL,
    "target_kind" TEXT NOT NULL,
    "target_external_id" TEXT NOT NULL,
    "target_title" TEXT NOT NULL,
    "target_path" TEXT NOT NULL,
    "target_reason" TEXT NOT NULL,
    "anchor_text" TEXT NOT NULL,
    "excerpt" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "status" "LinkSuggestionStatus" NOT NULL DEFAULT 'OPEN',
    "decided_by_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "link_suggestions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "link_suggestions_project_id_status_idx" ON "link_suggestions"("project_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "link_suggestions_project_id_source_external_id_target_exter_key" ON "link_suggestions"("project_id", "source_external_id", "target_external_id");

-- AddForeignKey
ALTER TABLE "link_suggestions" ADD CONSTRAINT "link_suggestions_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "link_suggestions" ADD CONSTRAINT "link_suggestions_test_run_id_fkey" FOREIGN KEY ("test_run_id") REFERENCES "test_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;
