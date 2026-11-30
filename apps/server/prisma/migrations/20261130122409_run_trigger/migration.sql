-- CreateEnum
CREATE TYPE "RunTrigger" AS ENUM ('MANUAL', 'SCHEDULE');

-- AlterTable
ALTER TABLE "test_runs" ADD COLUMN     "trigger" "RunTrigger" NOT NULL DEFAULT 'MANUAL';
