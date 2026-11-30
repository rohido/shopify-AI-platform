-- AlterTable
ALTER TABLE "ui_captures" ADD COLUMN     "baseline_capture_id" UUID,
ADD COLUMN     "diff_key" TEXT,
ADD COLUMN     "visual_changed_ratio" DOUBLE PRECISION;

-- CreateTable
CREATE TABLE "visual_baselines" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "page_key" TEXT NOT NULL,
    "viewport" TEXT NOT NULL,
    "capture_id" UUID NOT NULL,
    "accepted_by" UUID,
    "accepted_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "visual_baselines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "visual_baselines_project_id_page_key_viewport_key" ON "visual_baselines"("project_id", "page_key", "viewport");

-- AddForeignKey
ALTER TABLE "visual_baselines" ADD CONSTRAINT "visual_baselines_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
