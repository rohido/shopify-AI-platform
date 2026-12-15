-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "plan" TEXT;

-- CreateTable
CREATE TABLE "audit_usages" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "project_id" UUID,
    "test_run_id" UUID,
    "counted" BOOLEAN NOT NULL,
    "pages" INTEGER NOT NULL,
    "browser_seconds" INTEGER NOT NULL,
    "started_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "audit_usages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "audit_usages_test_run_id_key" ON "audit_usages"("test_run_id");

-- CreateIndex
CREATE INDEX "audit_usages_organization_id_started_at_idx" ON "audit_usages"("organization_id", "started_at");

-- CreateIndex
CREATE INDEX "audit_usages_project_id_started_at_idx" ON "audit_usages"("project_id", "started_at");

-- AddForeignKey
ALTER TABLE "audit_usages" ADD CONSTRAINT "audit_usages_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_usages" ADD CONSTRAINT "audit_usages_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_usages" ADD CONSTRAINT "audit_usages_test_run_id_fkey" FOREIGN KEY ("test_run_id") REFERENCES "test_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;
