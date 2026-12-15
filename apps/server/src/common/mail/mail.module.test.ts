import { readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type MockSmtp, startMockSmtp } from '../../../test/helpers/mock-smtp.js';
import type { AppConfig } from '../config/app-config.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import {
  FileMailTransport,
  MailService,
  type MailTransport,
  SmtpMailTransport,
} from './mail.module.js';

const mail = {
  from: 'QA <no-reply@example.com>',
  to: ['a@example.com'],
  subject: 'Hello',
  html: '<p>Hi</p>',
  text: 'Hi',
};

describe('mail transports', () => {
  let smtp: MockSmtp;
  beforeAll(async () => {
    smtp = await startMockSmtp();
  });
  afterAll(() => smtp.close());
  const transport = (login: { user: string; password: string } | null) =>
    new SmtpMailTransport({ host: smtp.host, port: smtp.port, encrypted: false, login });

  it('send to a mail server, as HTML and as text', async () => {
    const to = ['a@example.com', 'b@example.com'];
    const { messageId } = await transport(null).send({ ...mail, to });
    expect(messageId).toMatch(/@/);
    expect(smtp.messages).toHaveLength(1);
    const [message] = smtp.messages;
    expect(message?.to).toEqual(to);
    for (const part of [
      'From: QA <no-reply@example.com>',
      'Subject: Hello',
      'Content-Type: text/plain',
      'Content-Type: text/html',
      '<p>Hi</p>',
      messageId,
    ]) {
      expect(message?.source).toContain(part);
    }
  });

  it('never send a password to a server that offers no encryption', async () => {
    smtp.commands.length = 0;
    const login = { user: 'user', password: 's3cret' };
    await expect(transport(login).send(mail)).rejects.toThrow();
    expect(smtp.messages).toHaveLength(1);
    expect(smtp.commands.join('\n')).not.toMatch(/AUTH|s3cret/);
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
