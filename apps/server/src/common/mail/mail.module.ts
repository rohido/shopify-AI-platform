import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import { Global, Inject, Injectable, Logger, Module } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { PrismaService } from '../prisma/prisma.service.js';

export interface OutgoingMail {
  to: string[];
  subject: string;
  html: string;
  text: string;
}

/** What an email is about (stored on `email_messages.kind`). */
export type EmailKind =
  | 'AUDIT_COMPLETED'
  | 'NEW_CRITICAL_ISSUES'
  | 'INVITATION'
  | 'PASSWORD_RESET'
  | 'PASSWORD_CHANGED'
  | 'WORKSPACE_DELETED'
  | 'JOBS_FAILED';

export interface MailTransport {
  send(mail: OutgoingMail & { from: string }): Promise<{ messageId: string }>;
}

export const MAIL_TRANSPORT = Symbol('MAIL_TRANSPORT');

/** Development: each email becomes `<id>.json` + `<id>.html` in MAIL_DIR. */
export class FileMailTransport implements MailTransport {
  private readonly logger = new Logger(FileMailTransport.name);

  constructor(private readonly dir: string) {}

  async send(mail: OutgoingMail & { from: string }): Promise<{ messageId: string }> {
    const messageId = randomUUID();
    await mkdir(this.dir, { recursive: true });
    await writeFile(
      join(this.dir, `${messageId}.json`),
      JSON.stringify({ ...mail, sentAt: new Date().toISOString() }, null, 2),
    );
    await writeFile(join(this.dir, `${messageId}.html`), mail.html);
    this.logger.log(
      { subject: mail.subject, recipients: mail.to.length },
      `Email written to ${this.dir}`,
    );
    return { messageId };
  }
}

/** Production: Amazon SES v2 with the standard AWS credential chain. */
export class SesMailTransport implements MailTransport {
  constructor(private readonly client: Pick<SESv2Client, 'send'>) {}

  async send(mail: OutgoingMail & { from: string }): Promise<{ messageId: string }> {
    const result = await this.client.send(
      new SendEmailCommand({
        FromEmailAddress: mail.from,
        Destination: { ToAddresses: mail.to },
        Content: {
          Simple: {
            Subject: { Data: mail.subject, Charset: 'UTF-8' },
            Body: {
              Html: { Data: mail.html, Charset: 'UTF-8' },
              Text: { Data: mail.text, Charset: 'UTF-8' },
            },
          },
        },
      }),
    );
    return { messageId: result.MessageId ?? '' };
  }
}

/**
 * Sends platform email (notifications, invitations) and records every attempt in
 * `email_messages`. Failures are recorded and rethrown, so queue jobs retry them.
 */
@Injectable()
export class MailService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(MAIL_TRANSPORT) private readonly transport: MailTransport,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async send(kind: EmailKind, organizationId: string | null, mail: OutgoingMail): Promise<void> {
    try {
      const { messageId } = await this.transport.send({ ...mail, from: this.config.mail.from });
      await this.prisma.emailMessage.create({
        data: {
          organizationId,
          kind,
          to: mail.to,
          subject: mail.subject,
          status: 'SENT',
          providerMessageId: messageId,
        },
      });
    } catch (error) {
      await this.prisma.emailMessage.create({
        data: {
          organizationId,
          kind,
          to: mail.to,
          subject: mail.subject,
          status: 'FAILED',
          error: error instanceof Error ? error.message.slice(0, 500) : 'Send failed',
        },
      });
      throw error;
    }
  }
}

@Global()
@Module({
  providers: [
    {
      provide: MAIL_TRANSPORT,
      useFactory: (config: AppConfig): MailTransport =>
        config.mail.driver === 'ses'
          ? new SesMailTransport(
              new SESv2Client(config.mail.sesRegion ? { region: config.mail.sesRegion } : {}),
            )
          : new FileMailTransport(config.mail.dir),
      inject: [APP_CONFIG],
    },
    MailService,
  ],
  exports: [MailService],
})
export class MailModule {}
