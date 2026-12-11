-- AlterTable
ALTER TABLE "projects" ADD COLUMN     "crawler_signature_encrypted" TEXT,
ADD COLUMN     "crawler_signature_expires_at" TIMESTAMPTZ(3);
