-- CreateTable
CREATE TABLE "store_menus" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "external_id" TEXT NOT NULL,
    "handle" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "is_default" BOOLEAN NOT NULL,
    "items" JSONB NOT NULL,
    "last_sync_run_id" UUID NOT NULL,
    "last_synced_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "store_menus_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "store_menus_project_id_external_id_key" ON "store_menus"("project_id", "external_id");
