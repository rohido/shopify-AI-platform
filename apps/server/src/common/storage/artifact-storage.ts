/** Large evidence (page copies, screenshots, reports) lives here; the DB stores only keys. */
export interface ArtifactStorage {
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer | null>;
  /** Files that are gone already don't count as a failure. */
  delete(keys: readonly string[]): Promise<void>;
  /** Everything under a prefix of artifact-keys.ts. */
  deletePrefix(prefix: string): Promise<void>;
}

export const ARTIFACT_STORAGE = Symbol('ARTIFACT_STORAGE');

/** Throws unless the prefix names at least a kind and a project: nothing wider is ever deleted. */
export function assertErasable(prefix: string): void {
  if (!/^[a-z]+\/[\w-]+\/(?:[\w-]+\/)*$/.test(prefix)) {
    throw new Error(`Refusing to delete everything under "${prefix}"`);
  }
}
