-- CreateTable
CREATE TABLE "ui_captures" (
    "id" UUID NOT NULL,
    "test_run_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "page_url" TEXT NOT NULL,
    "page_type" "PageType" NOT NULL,
    "viewport" TEXT NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "http_status" INTEGER,
    "error" TEXT,
    "screenshot_key" TEXT,
    "thumbnail_key" TEXT,
    "image_width" INTEGER,
    "image_height" INTEGER,
    "full_height" INTEGER,
    "layout" JSONB,
    "log" JSONB,
    "duration_ms" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ui_captures_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ui_captures_project_id_page_url_viewport_idx" ON "ui_captures"("project_id", "page_url", "viewport");

-- CreateIndex
CREATE UNIQUE INDEX "ui_captures_test_run_id_page_url_viewport_key" ON "ui_captures"("test_run_id", "page_url", "viewport");

-- AddForeignKey
ALTER TABLE "ui_captures" ADD CONSTRAINT "ui_captures_test_run_id_fkey" FOREIGN KEY ("test_run_id") REFERENCES "test_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
