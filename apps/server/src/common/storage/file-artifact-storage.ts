import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type ArtifactStorage, assertErasable } from './artifact-storage.js';

/** A directory: development, or a single server that keeps its files on a disk of its own. */
export class FileArtifactStorage implements ArtifactStorage {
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

  async delete(keys: readonly string[]): Promise<void> {
    for (const key of keys) {
      await rm(this.resolve(key), { force: true });
    }
  }

  async deletePrefix(prefix: string): Promise<void> {
    assertErasable(prefix);
    await rm(this.resolve(prefix), { recursive: true, force: true });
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
