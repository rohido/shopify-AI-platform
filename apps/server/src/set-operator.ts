import { loadAppConfig } from './common/config/app-config.js';
import { PrismaService } from './common/prisma/prisma.service.js';
import { AuditLogService } from './modules/audit-logs/audit-log.service.js';

/**
 * Says who runs the platform itself (P13-05): operators see the queues page, can give failed jobs
 * another try and get an email when jobs fail. They need an account first.
 *   pnpm --filter @qa/server build && pnpm --filter @qa/server operator:set <email> <on|off>
 * Without arguments it lists the operators.
 */
const [address, wanted] = process.argv.slice(2).filter((argument) => argument !== '--');
const say = (text: string) => process.stdout.write(`${text}\n`);

const prisma = new PrismaService(loadAppConfig());
try {
  if (!address) {
    const operators = await prisma.user.findMany({
      where: { isOperator: true },
      select: { email: true },
      orderBy: { email: 'asc' },
    });
    say(operators.length === 0 ? 'No operators.' : 'Operators:');
    for (const { email } of operators) {
      say(`  ${email}`);
    }
  } else if (wanted !== 'on' && wanted !== 'off') {
    process.stderr.write('Usage: operator:set <email> <on|off>\n');
    process.exitCode = 1;
  } else {
    const [user] = await prisma.user.updateManyAndReturn({
      where: { email: address.trim().toLowerCase() },
      data: { isOperator: wanted === 'on' },
      select: { id: true, email: true },
    });
    if (user) {
      await new AuditLogService(prisma).record({
        action: 'operations.operator_changed',
        resourceType: 'user',
        resourceId: user.id,
        metadata: { operator: wanted === 'on' },
      });
      say(
        `${user.email} ${wanted === 'on' ? 'operates the platform now' : 'is no operator any more'}.`,
      );
    } else {
      process.stderr.write(`Nobody has an account with ${address}\n`);
      process.exitCode = 1;
    }
  }
} finally {
  await prisma.$disconnect();
}
