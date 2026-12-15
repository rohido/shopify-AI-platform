-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "deleted_at" TIMESTAMPTZ(3);

-- AlterTable
ALTER TABLE "projects" ADD COLUMN     "store_erasure_due_at" TIMESTAMPTZ(3);

-- AlterTable
ALTER TABLE "test_runs" ADD COLUMN     "evidence_removed_at" TIMESTAMPTZ(3);
