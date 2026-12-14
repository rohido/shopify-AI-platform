-- CreateEnum
CREATE TYPE "FigmaConnectionStatus" AS ENUM ('ACTIVE', 'INVALID');

-- CreateEnum
CREATE TYPE "FigmaFileStatus" AS ENUM ('PENDING', 'SYNCING', 'READY', 'FAILED');

-- CreateTable
CREATE TABLE "figma_connections" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "token_encrypted" TEXT NOT NULL,
    "figma_user_id" TEXT NOT NULL,
    "handle" TEXT NOT NULL,
    "status" "FigmaConnectionStatus" NOT NULL DEFAULT 'ACTIVE',
    "status_message" TEXT,
    "connected_by" UUID,
    "connected_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "figma_connections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "figma_files" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "file_key" TEXT NOT NULL,
    "link" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "version" TEXT,
    "status" "FigmaFileStatus" NOT NULL DEFAULT 'PENDING',
    "error" TEXT,
    "retry_at" TIMESTAMPTZ(3),
    "synced_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "figma_files_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "figma_frames" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "figma_file_id" UUID NOT NULL,
    "node_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "page" TEXT NOT NULL,
    "section" TEXT,
    "width" DOUBLE PRECISION NOT NULL,
    "height" DOUBLE PRECISION NOT NULL,
    "background" TEXT,
    "layers" JSONB NOT NULL,
    "selected" BOOLEAN NOT NULL DEFAULT false,
    "image_key" TEXT,
    "thumb_key" TEXT,
    "image_width" INTEGER,
    "image_height" INTEGER,
    "image_version" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "figma_frames_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "figma_connections_organization_id_key" ON "figma_connections"("organization_id");

-- CreateIndex
CREATE INDEX "figma_files_organization_id_idx" ON "figma_files"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "figma_files_project_id_file_key_key" ON "figma_files"("project_id", "file_key");

-- CreateIndex
CREATE INDEX "figma_frames_project_id_idx" ON "figma_frames"("project_id");

-- CreateIndex
CREATE UNIQUE INDEX "figma_frames_figma_file_id_node_id_key" ON "figma_frames"("figma_file_id", "node_id");

-- AddForeignKey
ALTER TABLE "figma_connections" ADD CONSTRAINT "figma_connections_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "figma_files" ADD CONSTRAINT "figma_files_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "figma_frames" ADD CONSTRAINT "figma_frames_figma_file_id_fkey" FOREIGN KEY ("figma_file_id") REFERENCES "figma_files"("id") ON DELETE CASCADE ON UPDATE CASCADE;
