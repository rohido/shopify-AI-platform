-- AlterTable
ALTER TABLE "projects" ADD COLUMN     "third_party_baseline_run_id" UUID;

-- CreateTable
CREATE TABLE "third_party_hosts" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "host" TEXT NOT NULL,
    "first_seen_at" TIMESTAMPTZ(3) NOT NULL,
    "first_seen_run_id" UUID NOT NULL,
    "last_seen_at" TIMESTAMPTZ(3) NOT NULL,
    "last_seen_run_id" UUID NOT NULL,

    CONSTRAINT "third_party_hosts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "third_party_hosts_project_id_host_key" ON "third_party_hosts"("project_id", "host");

-- AddForeignKey
ALTER TABLE "third_party_hosts" ADD CONSTRAINT "third_party_hosts_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
