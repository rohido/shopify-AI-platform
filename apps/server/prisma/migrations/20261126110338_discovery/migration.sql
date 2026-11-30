-- CreateEnum
CREATE TYPE "VerificationStatus" AS ENUM ('UNVERIFIED', 'VERIFIED');

-- CreateEnum
CREATE TYPE "VerificationMethod" AS ENUM ('DNS_TXT', 'SHOPIFY');

-- CreateEnum
CREATE TYPE "PageType" AS ENUM ('HOME', 'PRODUCT', 'COLLECTION', 'COLLECTION_LIST', 'BLOG', 'ARTICLE', 'PAGE', 'CART', 'SEARCH', 'ACCOUNT', 'POLICY', 'PASSWORD', 'OTHER');

-- CreateEnum
CREATE TYPE "DiscoverySource" AS ENUM ('SEED', 'LINK', 'SITEMAP');

-- CreateEnum
CREATE TYPE "AssetType" AS ENUM ('IMAGE', 'SCRIPT', 'STYLESHEET', 'IFRAME');

-- AlterTable
ALTER TABLE "projects" ADD COLUMN     "storefront_password_encrypted" TEXT,
ADD COLUMN     "verification_method" "VerificationMethod",
ADD COLUMN     "verification_status" "VerificationStatus" NOT NULL DEFAULT 'UNVERIFIED',
ADD COLUMN     "verification_token" TEXT NOT NULL DEFAULT replace((gen_random_uuid())::text, '-'::text, ''::text),
ADD COLUMN     "verified_at" TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "pages" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "url" TEXT NOT NULL,
    "final_url" TEXT,
    "canonical_url" TEXT,
    "page_type" "PageType" NOT NULL DEFAULT 'OTHER',
    "http_status" INTEGER,
    "depth" INTEGER NOT NULL,
    "discovered_via" "DiscoverySource" NOT NULL,
    "in_sitemap" BOOLEAN NOT NULL DEFAULT false,
    "is_indexable" BOOLEAN NOT NULL DEFAULT false,
    "title" TEXT,
    "content_type" TEXT,
    "response_time_ms" INTEGER,
    "content_length" INTEGER,
    "error" TEXT,
    "shopify_resource_type" TEXT,
    "shopify_resource_id" TEXT,
    "last_crawl_run_id" UUID,
    "last_crawled_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "pages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "page_links" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "page_id" UUID NOT NULL,
    "destination_url" TEXT NOT NULL,
    "is_internal" BOOLEAN NOT NULL,
    "anchor_text" TEXT,
    "rel" TEXT,
    "nofollow" BOOLEAN NOT NULL DEFAULT false,
    "http_status" INTEGER,
    "check_error" TEXT,
    "checked_at" TIMESTAMPTZ(3),

    CONSTRAINT "page_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "page_assets" (
    "id" UUID NOT NULL,
    "page_id" UUID NOT NULL,
    "asset_type" "AssetType" NOT NULL,
    "asset_url" TEXT NOT NULL,
    "alt_text" TEXT,
    "width" TEXT,
    "height" TEXT,
    "loading" TEXT,
    "is_third_party" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "page_assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "page_snapshots" (
    "id" UUID NOT NULL,
    "page_id" UUID NOT NULL,
    "test_run_id" UUID NOT NULL,
    "html_storage_key" TEXT,
    "metadata" JSONB NOT NULL,
    "captured_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "page_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "pages_project_id_last_crawl_run_id_idx" ON "pages"("project_id", "last_crawl_run_id");

-- CreateIndex
CREATE INDEX "pages_project_id_page_type_idx" ON "pages"("project_id", "page_type");

-- CreateIndex
CREATE UNIQUE INDEX "pages_project_id_url_key" ON "pages"("project_id", "url");

-- CreateIndex
CREATE INDEX "page_links_page_id_idx" ON "page_links"("page_id");

-- CreateIndex
CREATE INDEX "page_links_project_id_destination_url_idx" ON "page_links"("project_id", "destination_url");

-- CreateIndex
CREATE INDEX "page_assets_page_id_idx" ON "page_assets"("page_id");

-- CreateIndex
CREATE INDEX "page_snapshots_test_run_id_idx" ON "page_snapshots"("test_run_id");

-- CreateIndex
CREATE UNIQUE INDEX "page_snapshots_page_id_test_run_id_key" ON "page_snapshots"("page_id", "test_run_id");

-- AddForeignKey
ALTER TABLE "pages" ADD CONSTRAINT "pages_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "page_links" ADD CONSTRAINT "page_links_page_id_fkey" FOREIGN KEY ("page_id") REFERENCES "pages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "page_assets" ADD CONSTRAINT "page_assets_page_id_fkey" FOREIGN KEY ("page_id") REFERENCES "pages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "page_snapshots" ADD CONSTRAINT "page_snapshots_page_id_fkey" FOREIGN KEY ("page_id") REFERENCES "pages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "page_snapshots" ADD CONSTRAINT "page_snapshots_test_run_id_fkey" FOREIGN KEY ("test_run_id") REFERENCES "test_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
