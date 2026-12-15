-- AlterTable
ALTER TABLE "ui_captures" ADD COLUMN     "design" JSONB,
ADD COLUMN     "design_diff_key" TEXT,
ADD COLUMN     "design_key" TEXT;
