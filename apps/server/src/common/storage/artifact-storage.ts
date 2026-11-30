import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Global, Module } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';

/** Large evidence (HTML snapshots, screenshots, reports) lives here; the DB stores only keys. */
export interface ArtifactStorage {
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer | null>;
}

export const ARTIFACT_STORAGE = Symbol('ARTIFACT_STORAGE');

/** Local-disk driver for development and single-box deployments (S3 driver: PLAN P13-09). */
export class FsArtifactStorage implements ArtifactStorage {
  private readonly root: string;

  constructor(root: string) {
    this.root = path.resolve(root);
  }

  async put(key: string, body: Buffer): Promise<void> {
    const file = this.resolve(key);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, body);
  }

  async get(key: string): Promise<Buffer | null> {
    try {
      return await readFile(this.resolve(key));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return null;
      }
      throw error;
    }
  }

  /** Keys are relative paths; anything escaping the root is rejected. */
  private resolve(key: string): string {
    const file = path.resolve(this.root, key);
    if (!file.startsWith(`${this.root}${path.sep}`)) {
      throw new Error(`Invalid artifact key: ${key}`);
    }
    return file;
  }
}

@Global()
@Module({
  providers: [
    {
      provide: ARTIFACT_STORAGE,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig): ArtifactStorage =>
        new FsArtifactStorage(config.artifactsDir),
    },
  ],
  exports: [ARTIFACT_STORAGE],
})
export class StorageModule {}
