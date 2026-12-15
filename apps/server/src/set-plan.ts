import { loadAppConfig } from './common/config/app-config.js';
import { PrismaService } from './common/prisma/prisma.service.js';
import { AuditLogService } from './modules/audit-logs/audit-log.service.js';
import { PlansService } from './modules/plans/plans.service.js';

/**
 * Puts a workspace on a plan (P13-01, D-073), by its id or the slug Settings shows:
 *   pnpm --filter @qa/server build && pnpm --filter @qa/server plan:set <workspace> <PLAN|DEFAULT>
 * DEFAULT goes back to the deployment's default plan (`DEFAULT_PLAN`). Without arguments it lists
 * the configured plans. The change is audit-logged and applies at once.
 */
const [workspace, plan] = process.argv.slice(2).filter((argument) => argument !== '--');
const say = (text: string) => process.stdout.write(`${text}\n`);

const config = loadAppConfig();
if (!workspace || !plan) {
  say('Usage: plan:set <workspace id or slug> <PLAN|DEFAULT>');
  for (const [id, { name }] of Object.entries(config.plans)) {
    say(`  ${id.padEnd(12)} ${name}${id === config.defaultPlan ? ' (default)' : ''}`);
  }
  process.exit(workspace ? 1 : 0);
}

const prisma = new PrismaService(config);
try {
  const plans = new PlansService(config, prisma, new AuditLogService(prisma));
  const assigned = await plans.assign(workspace, plan === 'DEFAULT' ? null : plan);
  say(`${workspace} is now on ${assigned.name} (${assigned.id}).`);
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
