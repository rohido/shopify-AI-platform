import { readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import { describe, expect, it } from 'vitest';
import type { AppConfig } from '../config/app-config.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import {
  FileMailTransport,
  MailService,
  type MailTransport,
  SesMailTransport,
} from './mail.module.js';

const mail = {
  from: 'QA <no-reply@example.com>',
  to: ['a@example.com'],
  subject: 'Hello',
  html: '<p>Hi</p>',
  text: 'Hi',
};

describe('mail transports', () => {
  it('send through SES v2 with HTML and text parts', async () => {
    const commands: SendEmailCommand[] = [];
    const client = {
      send: async (command: SendEmailCommand) => {
        commands.push(command);
        return { MessageId: 'ses-1', $metadata: {} };
      },
    } as unknown as Pick<SESv2Client, 'send'>;
    expect(await new SesMailTransport(client).send(mail)).toEqual({ messageId: 'ses-1' });
    expect(commands[0]?.input).toEqual({
      FromEmailAddress: 'QA <no-reply@example.com>',
      Destination: { ToAddresses: ['a@example.com'] },
      Content: {
        Simple: {
          Subject: { Data: 'Hello', Charset: 'UTF-8' },
          Body: {
            Html: { Data: '<p>Hi</p>', Charset: 'UTF-8' },
            Text: { Data: 'Hi', Charset: 'UTF-8' },
          },
        },
      },
    });
  });

  it('write each email to disk in development', async () => {
    const dir = path.join(tmpdir(), `qa-mail-unit-${process.pid}`);
    const { messageId } = await new FileMailTransport(dir).send(mail);
    const stored = JSON.parse(await readFile(path.join(dir, `${messageId}.json`), 'utf8'));
    expect(stored).toMatchObject({ to: ['a@example.com'], subject: 'Hello' });
    expect(await readFile(path.join(dir, `${messageId}.html`), 'utf8')).toBe('<p>Hi</p>');
    await rm(dir, { recursive: true, force: true });
  });
});

describe('MailService', () => {
  function setup(transport: MailTransport) {
    const rows: Record<string, unknown>[] = [];
    const prisma = {
      emailMessage: {
        create: async ({ data }: { data: Record<string, unknown> }) => {
          rows.push(data);
          return data;
        },
      },
    } as unknown as PrismaService;
    const config = { mail: { from: 'QA <no-reply@example.com>' } } as AppConfig;
    return { rows, service: new MailService(prisma, transport, config) };
  }

  it('records sent emails with the provider id', async () => {
    const { rows, service } = setup({ send: async () => ({ messageId: 'm-1' }) });
    await service.send('INVITATION', 'org-1', {
      to: ['a@example.com'],
      subject: 'S',
      html: 'h',
      text: 't',
    });
    expect(rows).toEqual([
      {
        organizationId: 'org-1',
        kind: 'INVITATION',
        to: ['a@example.com'],
        subject: 'S',
        status: 'SENT',
        providerMessageId: 'm-1',
      },
    ]);
  });

  it('records failures and rethrows them so jobs retry', async () => {
    const { rows, service } = setup({
      send: async () => {
        throw new Error('Throttling: maximum sending rate exceeded');
      },
    });
    await expect(
      service.send('AUDIT_COMPLETED', null, {
        to: ['a@example.com'],
        subject: 'S',
        html: 'h',
        text: 't',
      }),
    ).rejects.toThrow('Throttling');
    expect(rows[0]).toMatchObject({
      status: 'FAILED',
      error: 'Throttling: maximum sending rate exceeded',
    });
  });
});
