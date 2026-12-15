import type { AddressInfo } from 'node:net';
import { createServer, type Socket } from 'node:net';

export interface MockSmtp {
  host: string;
  port: number;
  /** Every command as sent, the message bodies left out. */
  commands: string[];
  messages: { to: string[]; source: string }[];
  close(): Promise<void>;
}

const ANSWERS: Record<string, string> = {
  DATA: '354 go on',
  STARTTLS: '502 no encryption here',
  QUIT: '221 bye',
};

/** A mail server that takes every message, without encryption and without offering any. */
export async function startMockSmtp(): Promise<MockSmtp> {
  const commands: string[] = [];
  const messages: MockSmtp['messages'] = [];
  const sockets = new Set<Socket>();

  const talk = (socket: Socket) => {
    const say = (line: string) => socket.write(`${line}\r\n`);
    let to: string[] = [];
    let buffer = '';
    let inMessage = false;
    say('220 mock ESMTP');
    socket.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      for (;;) {
        const end = buffer.indexOf(inMessage ? '\r\n.\r\n' : '\r\n');
        if (end < 0) {
          return;
        }
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + (inMessage ? 5 : 2));
        if (inMessage) {
          messages.push({ to, source: line });
          [inMessage, to] = [false, []];
          say('250 queued');
          continue;
        }
        commands.push(line);
        const [verb = ''] = line.toUpperCase().split(/[ :]/);
        if (verb === 'RCPT') {
          to.push(/<(.+)>/.exec(line)?.[1] ?? '');
        }
        inMessage = verb === 'DATA';
        say(ANSWERS[verb] ?? '250 ok');
      }
    });
  };

  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    talk(socket);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { address, port } = server.address() as AddressInfo;
  return {
    host: address,
    port,
    commands,
    messages,
    close: () =>
      new Promise((resolve) => {
        for (const socket of sockets) {
          socket.destroy();
        }
        server.close(() => resolve());
      }),
  };
}
