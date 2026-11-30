-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "RuleScope" ADD VALUE 'PRODUCT';
ALTER TYPE "RuleScope" ADD VALUE 'VARIANT';
ALTER TYPE "RuleScope" ADD VALUE 'INVENTORY_LEVEL';
ALTER TYPE "RuleScope" ADD VALUE 'COLLECTION';
ALTER TYPE "RuleScope" ADD VALUE 'ARTICLE';
ALTER TYPE "RuleScope" ADD VALUE 'MEDIA';

-- AlterTable
ALTER TABLE "articles" ADD COLUMN     "image_height" INTEGER,
ADD COLUMN     "image_width" INTEGER,
ADD COLUMN     "seo_description" TEXT,
ADD COLUMN     "seo_title" TEXT;

-- AlterTable
ALTER TABLE "collections" ADD COLUMN     "image_alt" TEXT,
ADD COLUMN     "image_height" INTEGER,
ADD COLUMN     "image_url" TEXT,
ADD COLUMN     "image_width" INTEGER;

-- AlterTable
ALTER TABLE "rule_executions" ADD COLUMN     "score_weight" DOUBLE PRECISION NOT NULL DEFAULT 0;
