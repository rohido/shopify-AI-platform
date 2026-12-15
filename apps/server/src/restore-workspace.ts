import { loadAppConfig } from './common/config/app-config.js';
import { PrismaService } from './common/prisma/prisma.service.js';
import { AuditLogService } from './modules/audit-logs/audit-log.service.js';

/**
 * Brings back a workspace an owner deleted (D-076), as long as it wasn't erased yet, by its id or
 * slug:
 *   pnpm --filter @qa/server build && pnpm --filter @qa/server workspace:restore <workspace>
 * Without arguments it lists the deleted workspaces and when each is erased.
 */
const [wanted] = process.argv.slice(2).filter((argument) => argument !== '--');
const say = (text: string) => process.stdout.write(`${text}\n`);

const config = loadAppConfig();
const prisma = new PrismaService(config);
try {
  const deleted = await prisma.organization.findMany({
    where: { deletedAt: { not: null } },
    select: { id: true, slug: true, name: true, deletedAt: true },
    orderBy: { deletedAt: 'asc' },
  });
  const workspace = deleted.find(({ id, slug }) => id === wanted || slug === wanted);
  if (workspace) {
    await prisma.$transaction(async (tx) => {
      await tx.organization.update({
        where: { id: workspace.id },
        data: { status: 'ACTIVE', deletedAt: null },
      });
      await new AuditLogService(prisma).recordIn(tx, {
        action: 'organization.restored',
        organizationId: workspace.id,
        resourceType: 'organization',
        resourceId: workspace.id,
      });
    });
    say(`${workspace.name} is open again for its members.`);
  } else if (wanted) {
    process.stderr.write(`No deleted workspace with the id or slug ${wanted}\n`);
    process.exitCode = 1;
  } else {
    say(deleted.length === 0 ? 'No deleted workspaces.' : 'Deleted workspaces, erased after:');
    for (const { slug, name, deletedAt } of deleted) {
      const due = new Date((deletedAt?.getTime() ?? 0) + config.retention.graceMs);
      say(`  ${due.toISOString()}  ${slug}  ${name}`);
    }
  }
} finally {
  await prisma.$disconnect();
}
