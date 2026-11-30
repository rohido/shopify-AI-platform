-- CreateEnum
CREATE TYPE "StoreConnectionMode" AS ENUM ('OAUTH', 'CLIENT_CREDENTIALS', 'ACCESS_TOKEN');

-- CreateEnum
CREATE TYPE "StoreConnectionStatus" AS ENUM ('ACTIVE', 'NEEDS_REAUTH', 'DISCONNECTED');

-- CreateEnum
CREATE TYPE "SyncRunStatus" AS ENUM ('PENDING', 'RUNNING', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "SyncTrigger" AS ENUM ('CONNECT', 'MANUAL', 'AUDIT', 'WEBHOOK');

-- CreateEnum
CREATE TYPE "ProductStatus" AS ENUM ('ACTIVE', 'DRAFT', 'ARCHIVED', 'UNLISTED');

-- CreateEnum
CREATE TYPE "InventoryPolicy" AS ENUM ('DENY', 'CONTINUE');

-- CreateEnum
CREATE TYPE "CollectionType" AS ENUM ('MANUAL', 'SMART');

-- CreateTable
CREATE TABLE "project_integrations" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'SHOPIFY',
    "mode" "StoreConnectionMode" NOT NULL,
    "status" "StoreConnectionStatus" NOT NULL DEFAULT 'ACTIVE',
    "status_message" TEXT,
    "shop_domain" TEXT NOT NULL,
    "client_id" TEXT,
    "client_secret_encrypted" TEXT,
    "access_token_encrypted" TEXT,
    "refresh_token_encrypted" TEXT,
    "access_token_expires_at" TIMESTAMPTZ(3),
    "refresh_token_expires_at" TIMESTAMPTZ(3),
    "scopes" TEXT[],
    "shop_info" JSONB,
    "connected_by" UUID,
    "connected_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "project_integrations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sync_runs" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "test_run_id" UUID,
    "status" "SyncRunStatus" NOT NULL DEFAULT 'PENDING',
    "trigger" "SyncTrigger" NOT NULL,
    "updated_since" TIMESTAMPTZ(3),
    "counts" JSONB,
    "skipped_lines" INTEGER NOT NULL DEFAULT 0,
    "error_message" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMPTZ(3),
    "completed_at" TIMESTAMPTZ(3),

    CONSTRAINT "sync_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "products" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "external_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "handle" TEXT NOT NULL,
    "description_html" TEXT NOT NULL,
    "vendor" TEXT,
    "product_type" TEXT,
    "category" TEXT,
    "status" "ProductStatus" NOT NULL,
    "tags" TEXT[],
    "published_at" TIMESTAMPTZ(3),
    "online_store_url" TEXT,
    "seo_title" TEXT,
    "seo_description" TEXT,
    "total_inventory" INTEGER,
    "tracks_inventory" BOOLEAN NOT NULL,
    "has_only_default_variant" BOOLEAN NOT NULL,
    "template_suffix" TEXT,
    "featured_media_id" TEXT,
    "publications" JSONB NOT NULL,
    "metafields" JSONB NOT NULL,
    "source_created_at" TIMESTAMPTZ(3) NOT NULL,
    "source_updated_at" TIMESTAMPTZ(3) NOT NULL,
    "last_sync_run_id" UUID NOT NULL,
    "last_synced_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_variants" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "external_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "sku" TEXT,
    "barcode" TEXT,
    "price" DECIMAL(14,4) NOT NULL,
    "compare_at_price" DECIMAL(14,4),
    "taxable" BOOLEAN NOT NULL,
    "inventory_policy" "InventoryPolicy" NOT NULL,
    "inventory_quantity" INTEGER,
    "position" INTEGER NOT NULL,
    "options" JSONB NOT NULL,
    "inventory_item_id" TEXT,
    "inventory_tracked" BOOLEAN NOT NULL,
    "requires_shipping" BOOLEAN NOT NULL,
    "last_sync_run_id" UUID NOT NULL,
    "last_synced_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "product_variants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_media" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "external_id" TEXT NOT NULL,
    "media_type" TEXT NOT NULL,
    "alt_text" TEXT,
    "status" TEXT,
    "source_url" TEXT,
    "width" INTEGER,
    "height" INTEGER,
    "position" INTEGER NOT NULL,
    "last_sync_run_id" UUID NOT NULL,
    "last_synced_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "product_media_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "locations" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "external_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL,
    "fulfills_online_orders" BOOLEAN NOT NULL,
    "country_code" TEXT,
    "city" TEXT,
    "last_sync_run_id" UUID NOT NULL,
    "last_synced_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "locations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_inventory" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "external_id" TEXT NOT NULL,
    "inventory_item_id" TEXT NOT NULL,
    "location_external_id" TEXT NOT NULL,
    "sku" TEXT,
    "tracked" BOOLEAN NOT NULL,
    "available" INTEGER,
    "on_hand" INTEGER,
    "committed" INTEGER,
    "incoming" INTEGER,
    "last_sync_run_id" UUID NOT NULL,
    "captured_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "product_inventory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "collections" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "external_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "handle" TEXT NOT NULL,
    "description_html" TEXT NOT NULL,
    "sort_order" TEXT,
    "template_suffix" TEXT,
    "seo_title" TEXT,
    "seo_description" TEXT,
    "collection_type" "CollectionType" NOT NULL,
    "rules" JSONB,
    "publications" JSONB NOT NULL,
    "product_count" INTEGER NOT NULL,
    "source_updated_at" TIMESTAMPTZ(3) NOT NULL,
    "last_sync_run_id" UUID NOT NULL,
    "last_synced_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "collections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "collection_products" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "collection_id" UUID NOT NULL,
    "product_external_id" TEXT NOT NULL,
    "position" INTEGER NOT NULL,

    CONSTRAINT "collection_products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "blogs" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "external_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "handle" TEXT NOT NULL,
    "last_sync_run_id" UUID NOT NULL,
    "last_synced_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "blogs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "articles" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "blog_id" UUID NOT NULL,
    "external_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "handle" TEXT NOT NULL,
    "body_html" TEXT NOT NULL,
    "summary" TEXT,
    "author" TEXT,
    "is_published" BOOLEAN NOT NULL,
    "published_at" TIMESTAMPTZ(3),
    "tags" TEXT[],
    "image_url" TEXT,
    "image_alt" TEXT,
    "source_updated_at" TIMESTAMPTZ(3) NOT NULL,
    "last_sync_run_id" UUID NOT NULL,
    "last_synced_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "articles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shop_pages" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "external_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "handle" TEXT NOT NULL,
    "body_html" TEXT NOT NULL,
    "body_summary" TEXT,
    "is_published" BOOLEAN NOT NULL,
    "published_at" TIMESTAMPTZ(3),
    "template_suffix" TEXT,
    "source_updated_at" TIMESTAMPTZ(3) NOT NULL,
    "last_sync_run_id" UUID NOT NULL,
    "last_synced_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "shop_pages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "project_integrations_project_id_key" ON "project_integrations"("project_id");

-- CreateIndex
CREATE INDEX "project_integrations_shop_domain_idx" ON "project_integrations"("shop_domain");

-- CreateIndex
CREATE INDEX "sync_runs_project_id_created_at_idx" ON "sync_runs"("project_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "products_project_id_status_idx" ON "products"("project_id", "status");

-- CreateIndex
CREATE INDEX "products_project_id_handle_idx" ON "products"("project_id", "handle");

-- CreateIndex
CREATE UNIQUE INDEX "products_project_id_external_id_key" ON "products"("project_id", "external_id");

-- CreateIndex
CREATE INDEX "product_variants_product_id_idx" ON "product_variants"("product_id");

-- CreateIndex
CREATE INDEX "product_variants_project_id_sku_idx" ON "product_variants"("project_id", "sku");

-- CreateIndex
CREATE INDEX "product_variants_project_id_inventory_item_id_idx" ON "product_variants"("project_id", "inventory_item_id");

-- CreateIndex
CREATE UNIQUE INDEX "product_variants_project_id_external_id_key" ON "product_variants"("project_id", "external_id");

-- CreateIndex
CREATE INDEX "product_media_product_id_idx" ON "product_media"("product_id");

-- CreateIndex
CREATE UNIQUE INDEX "product_media_project_id_external_id_key" ON "product_media"("project_id", "external_id");

-- CreateIndex
CREATE UNIQUE INDEX "locations_project_id_external_id_key" ON "locations"("project_id", "external_id");

-- CreateIndex
CREATE INDEX "product_inventory_project_id_inventory_item_id_idx" ON "product_inventory"("project_id", "inventory_item_id");

-- CreateIndex
CREATE UNIQUE INDEX "product_inventory_project_id_external_id_key" ON "product_inventory"("project_id", "external_id");

-- CreateIndex
CREATE UNIQUE INDEX "collections_project_id_external_id_key" ON "collections"("project_id", "external_id");

-- CreateIndex
CREATE INDEX "collection_products_project_id_product_external_id_idx" ON "collection_products"("project_id", "product_external_id");

-- CreateIndex
CREATE UNIQUE INDEX "collection_products_collection_id_product_external_id_key" ON "collection_products"("collection_id", "product_external_id");

-- CreateIndex
CREATE UNIQUE INDEX "blogs_project_id_external_id_key" ON "blogs"("project_id", "external_id");

-- CreateIndex
CREATE INDEX "articles_blog_id_idx" ON "articles"("blog_id");

-- CreateIndex
CREATE UNIQUE INDEX "articles_project_id_external_id_key" ON "articles"("project_id", "external_id");

-- CreateIndex
CREATE UNIQUE INDEX "shop_pages_project_id_external_id_key" ON "shop_pages"("project_id", "external_id");

-- AddForeignKey
ALTER TABLE "project_integrations" ADD CONSTRAINT "project_integrations_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sync_runs" ADD CONSTRAINT "sync_runs_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_media" ADD CONSTRAINT "product_media_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collection_products" ADD CONSTRAINT "collection_products_collection_id_fkey" FOREIGN KEY ("collection_id") REFERENCES "collections"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "articles" ADD CONSTRAINT "articles_blog_id_fkey" FOREIGN KEY ("blog_id") REFERENCES "blogs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
