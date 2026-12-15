-- CreateTable
CREATE TABLE "design_references" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "page_type" "PageType" NOT NULL,
    "viewport" TEXT NOT NULL,
    "figma_frame_id" UUID,
    "file_name" TEXT,
    "image_key" TEXT,
    "thumb_key" TEXT,
    "image_width" INTEGER,
    "image_height" INTEGER,
    "page_url" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "design_references_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "design_references_figma_frame_id_idx" ON "design_references"("figma_frame_id");

-- CreateIndex
CREATE UNIQUE INDEX "design_references_project_id_page_type_viewport_key" ON "design_references"("project_id", "page_type", "viewport");

-- AddForeignKey
ALTER TABLE "design_references" ADD CONSTRAINT "design_references_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "design_references" ADD CONSTRAINT "design_references_figma_frame_id_fkey" FOREIGN KEY ("figma_frame_id") REFERENCES "figma_frames"("id") ON DELETE CASCADE ON UPDATE CASCADE;
