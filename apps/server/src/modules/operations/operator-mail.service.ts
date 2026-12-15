import { Injectable } from '@nestjs/common';
import { type EmailKind, MailService, type OutgoingMail } from '../../common/mail/mail.module.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';

/** Email to the people who run the platform, one each. */
@Injectable()
export class OperatorMailService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
  ) {}

  /** False when nobody operates the platform yet, so nobody was told. */
  async tell(kind: EmailKind, email: Omit<OutgoingMail, 'to'>): Promise<boolean> {
    const operators = await this.prisma.user.findMany({
      where: { isOperator: true },
      select: { email: true },
    });
    for (const { email: address } of operators) {
      await this.mail.send(kind, null, { to: [address], ...email });
    }
    return operators.length > 0;
  }
}
