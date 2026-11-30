-- CreateEnum
CREATE TYPE "Severity" AS ENUM ('CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO');

-- CreateEnum
CREATE TYPE "FindingType" AS ENUM ('DEFECT', 'WARNING', 'RECOMMENDATION', 'INFO');

-- CreateEnum
CREATE TYPE "IssueStatus" AS ENUM ('OPEN', 'IN_PROGRESS', 'FIXED', 'VERIFIED', 'IGNORED', 'REOPENED');

-- CreateEnum
CREATE TYPE "IssueCategory" AS ENUM ('UI', 'UX', 'SEO', 'CONTENT', 'PRODUCT_DATA', 'INVENTORY', 'COLLECTION', 'BLOG', 'MEDIA', 'SECURITY');

-- CreateEnum
CREATE TYPE "RuleScope" AS ENUM ('PAGE', 'GROUP', 'SITE', 'LINK', 'COOKIE');

-- CreateEnum
CREATE TYPE "RuleExecutionStatus" AS ENUM ('EXECUTED', 'NOT_APPLICABLE', 'ERRORED');

-- CreateEnum
CREATE TYPE "IssueChangeReason" AS ENUM ('DETECTED', 'USER', 'AUTO_RESOLVED', 'AUTO_REOPENED');

-- CreateTable
CREATE TABLE "issues" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "rule_id" TEXT NOT NULL,
    "module" "AuditModule" NOT NULL,
    "category" "IssueCategory" NOT NULL,
    "severity" "Severity" NOT NULL,
    "finding_type" "FindingType" NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "recommendation" TEXT NOT NULL,
    "entity_type" "RuleScope" NOT NULL,
    "entity_key" TEXT NOT NULL,
    "page_url" TEXT,
    "status" "IssueStatus" NOT NULL DEFAULT 'OPEN',
    "confidence" DOUBLE PRECISION NOT NULL DEFAULT 1,
    "occurrence_count" INTEGER NOT NULL DEFAULT 1,
    "first_seen_run_id" UUID NOT NULL,
    "last_seen_run_id" UUID NOT NULL,
    "first_detected_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_detected_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMPTZ(3),
    "assignee_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "issues_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "issue_occurrences" (
    "id" UUID NOT NULL,
    "issue_id" UUID NOT NULL,
    "test_run_id" UUID NOT NULL,
    "severity" "Severity" NOT NULL,
    "evidence" JSONB NOT NULL,
    "detected_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "issue_occurrences_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "issue_comments" (
    "id" UUID NOT NULL,
    "issue_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "body" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "issue_comments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "issue_history" (
    "id" UUID NOT NULL,
    "issue_id" UUID NOT NULL,
    "from_status" "IssueStatus",
    "to_status" "IssueStatus" NOT NULL,
    "reason" "IssueChangeReason" NOT NULL,
    "changed_by" UUID,
    "test_run_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "issue_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rule_executions" (
    "id" UUID NOT NULL,
    "test_run_id" UUID NOT NULL,
    "rule_id" TEXT NOT NULL,
    "module" "AuditModule" NOT NULL,
    "status" "RuleExecutionStatus" NOT NULL,
    "applicable" INTEGER NOT NULL,
    "failed" INTEGER NOT NULL,
    "error" TEXT,
    "duration_ms" INTEGER,

    CONSTRAINT "rule_executions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "module_summaries" (
    "id" UUID NOT NULL,
    "test_run_id" UUID NOT NULL,
    "module" "AuditModule" NOT NULL,
    "score" INTEGER,
    "total_checks" INTEGER NOT NULL,
    "passed_checks" INTEGER NOT NULL,
    "failed_checks" INTEGER NOT NULL,
    "findings_by_severity" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "module_summaries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "issues_organization_id_status_idx" ON "issues"("organization_id", "status");

-- CreateIndex
CREATE INDEX "issues_project_id_module_status_idx" ON "issues"("project_id", "module", "status");

-- CreateIndex
CREATE INDEX "issues_last_seen_run_id_idx" ON "issues"("last_seen_run_id");

-- CreateIndex
CREATE UNIQUE INDEX "issues_project_id_fingerprint_key" ON "issues"("project_id", "fingerprint");

-- CreateIndex
CREATE INDEX "issue_occurrences_test_run_id_idx" ON "issue_occurrences"("test_run_id");

-- CreateIndex
CREATE UNIQUE INDEX "issue_occurrences_issue_id_test_run_id_key" ON "issue_occurrences"("issue_id", "test_run_id");

-- CreateIndex
CREATE INDEX "issue_comments_issue_id_created_at_idx" ON "issue_comments"("issue_id", "created_at");

-- CreateIndex
CREATE INDEX "issue_history_issue_id_created_at_idx" ON "issue_history"("issue_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "rule_executions_test_run_id_rule_id_key" ON "rule_executions"("test_run_id", "rule_id");

-- CreateIndex
CREATE UNIQUE INDEX "module_summaries_test_run_id_module_key" ON "module_summaries"("test_run_id", "module");

-- AddForeignKey
ALTER TABLE "issues" ADD CONSTRAINT "issues_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issues" ADD CONSTRAINT "issues_assignee_id_fkey" FOREIGN KEY ("assignee_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issue_occurrences" ADD CONSTRAINT "issue_occurrences_issue_id_fkey" FOREIGN KEY ("issue_id") REFERENCES "issues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issue_occurrences" ADD CONSTRAINT "issue_occurrences_test_run_id_fkey" FOREIGN KEY ("test_run_id") REFERENCES "test_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issue_comments" ADD CONSTRAINT "issue_comments_issue_id_fkey" FOREIGN KEY ("issue_id") REFERENCES "issues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issue_comments" ADD CONSTRAINT "issue_comments_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issue_history" ADD CONSTRAINT "issue_history_issue_id_fkey" FOREIGN KEY ("issue_id") REFERENCES "issues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issue_history" ADD CONSTRAINT "issue_history_changed_by_fkey" FOREIGN KEY ("changed_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rule_executions" ADD CONSTRAINT "rule_executions_test_run_id_fkey" FOREIGN KEY ("test_run_id") REFERENCES "test_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "module_summaries" ADD CONSTRAINT "module_summaries_test_run_id_fkey" FOREIGN KEY ("test_run_id") REFERENCES "test_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
