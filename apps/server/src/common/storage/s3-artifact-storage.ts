import {
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  NoSuchKey,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { type ArtifactStorage, assertErasable } from './artifact-storage.js';

/** The most keys S3 takes in one delete request. */
const DELETE_BATCH = 1000;

/** Credentials come from the standard AWS chain (instance or task role, environment). */
export function s3ClientOf({
  region,
  endpoint,
}: {
  region: string | null;
  /** Storage that speaks S3 outside AWS; null for S3 itself. */
  endpoint: string | null;
}): S3Client {
  return new S3Client({
    ...(region ? { region } : {}),
    ...(endpoint
      ? {
          endpoint,
          // Others often lack bucket subdomains and the SDK's extra checksums.
          forcePathStyle: true,
          requestChecksumCalculation: 'WHEN_REQUIRED' as const,
          responseChecksumValidation: 'WHEN_REQUIRED' as const,
        }
      : {}),
  });
}

/** A private bucket: what production with more than one server needs. */
export class S3ArtifactStorage implements ArtifactStorage {
  constructor(
    private readonly client: S3Client,
    private readonly bucket: string,
  ) {}

  async put(key: string, body: Buffer, contentType: string): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
      }),
    );
  }

  async get(key: string): Promise<Buffer | null> {
    try {
      const { Body } = await this.client.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      return Body ? Buffer.from(await Body.transformToByteArray()) : null;
    } catch (error) {
      if (error instanceof NoSuchKey) {
        return null;
      }
      throw error;
    }
  }

  async delete(keys: readonly string[]): Promise<void> {
    for (let start = 0; start < keys.length; start += DELETE_BATCH) {
      const { Errors } = await this.client.send(
        new DeleteObjectsCommand({
          Bucket: this.bucket,
          Delete: {
            Objects: keys.slice(start, start + DELETE_BATCH).map((Key) => ({ Key })),
            Quiet: true,
          },
        }),
      );
      const [first] = Errors ?? [];
      if (first) {
        throw new Error(`S3 kept ${Errors?.length} file(s), e.g. ${first.Key}: ${first.Message}`);
      }
    }
  }

  async deletePrefix(prefix: string): Promise<void> {
    assertErasable(prefix);
    let next: string | undefined;
    do {
      const page = await this.client.send(
        new ListObjectsV2Command({
          Bucket: this.bucket,
          Prefix: prefix,
          ...(next ? { ContinuationToken: next } : {}),
        }),
      );
      await this.delete((page.Contents ?? []).flatMap(({ Key }) => (Key ? [Key] : [])));
      next = page.NextContinuationToken;
    } while (next);
  }
}
