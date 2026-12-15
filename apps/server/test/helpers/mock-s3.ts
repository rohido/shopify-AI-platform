import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface MockS3 {
  endpoint: string;
  /** What the bucket holds: key → body and content type. */
  objects: Map<string, { body: Buffer; contentType: string }>;
  /** Method and query of every request, e.g. `GET ?list-type=2&prefix=…`. */
  requests: string[];
  /** Keys the bucket won't delete, as with an object lock. */
  locked: Set<string>;
  close(): Promise<void>;
}

const XML = { 'content-type': 'application/xml' };
const escapeXml = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;');

async function bodyOf(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

/**
 * The part of S3 the storage driver uses, addressed by path (`/<bucket>/<key>`): put, get, list and
 * batch delete. Listings come two keys a page, so paging is always exercised; unsigned requests and
 * other buckets are refused.
 */
export async function startMockS3(bucket: string): Promise<MockS3> {
  const objects: MockS3['objects'] = new Map();
  const requests: string[] = [];
  const locked = new Set<string>();

  function fail(res: ServerResponse, status: number, code: string): void {
    res.writeHead(status, XML);
    res.end(`<Error><Code>${code}</Code><Message>${code}</Message></Error>`);
  }

  function list(res: ServerResponse, query: URLSearchParams): void {
    const prefix = query.get('prefix') ?? '';
    const after = query.get('continuation-token') ?? '';
    const keys = [...objects.keys()].filter((key) => key.startsWith(prefix) && key > after).sort();
    const page = keys.slice(0, 2);
    const more = keys.length > page.length;
    res.writeHead(200, XML);
    res.end(
      `<ListBucketResult><IsTruncated>${more}</IsTruncated>${page
        .map((key) => `<Contents><Key>${escapeXml(key)}</Key></Contents>`)
        .join(
          '',
        )}${more ? `<NextContinuationToken>${page.at(-1)}</NextContinuationToken>` : ''}</ListBucketResult>`,
    );
  }

  function remove(res: ServerResponse, body: string): void {
    const keys = [...body.matchAll(/<Key>([^<]+)<\/Key>/g)].map((match) => match[1] as string);
    const kept = keys.filter((key) => locked.has(key));
    for (const key of keys) {
      if (!locked.has(key)) {
        objects.delete(key);
      }
    }
    res.writeHead(200, XML);
    res.end(
      `<DeleteResult>${kept
        .map((key) => `<Error><Key>${key}</Key><Message>Access Denied</Message></Error>`)
        .join('')}</DeleteResult>`,
    );
  }

  const server = createServer((req, res) => {
    void bodyOf(req).then((body) => {
      const url = new URL(req.url ?? '/', 'http://mock');
      const [, name, ...rest] = url.pathname.split('/');
      const key = decodeURIComponent(rest.join('/'));
      requests.push(`${req.method} ${url.search}`);
      if (!req.headers.authorization?.startsWith('AWS4-HMAC-SHA256 ')) {
        fail(res, 403, 'AccessDenied');
      } else if (name !== bucket) {
        fail(res, 404, 'NoSuchBucket');
      } else if (req.method === 'PUT') {
        objects.set(key, { body, contentType: req.headers['content-type'] ?? '' });
        res.writeHead(200).end();
      } else if (req.method === 'POST' && url.searchParams.has('delete')) {
        remove(res, body.toString('utf8'));
      } else if (key === '') {
        list(res, url.searchParams);
      } else {
        const object = objects.get(key);
        if (object) {
          res.writeHead(200, { 'content-type': object.contentType }).end(object.body);
        } else {
          fail(res, 404, 'NoSuchKey');
        }
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    endpoint: `http://127.0.0.1:${port}`,
    objects,
    requests,
    locked,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
