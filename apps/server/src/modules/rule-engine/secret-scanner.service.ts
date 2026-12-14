import { gunzipSync } from 'node:zlib';
import { Inject, Injectable } from '@nestjs/common';
import { type SecretMatch, scanForSecrets } from '@qa/engine';
import { ARTIFACT_STORAGE, type ArtifactStorage } from '../../common/storage/artifact-storage.js';

/**
 * Scans stored page HTML (incl. inline scripts) for credential formats. Only redacted values and
 * hashes leave this service; raw matches are never logged or persisted.
 */
@Injectable()
export class SecretScannerService {
  constructor(@Inject(ARTIFACT_STORAGE) private readonly storage: ArtifactStorage) {}

  async scan(documents: readonly { url: string; htmlKey: string }[]): Promise<SecretMatch[]> {
    const matches: SecretMatch[] = [];
    for (const document of documents) {
      const body = await this.storage.get(document.htmlKey);
      if (body) {
        matches.push(
          ...scanForSecrets(gunzipSync(body).toString('utf8'), {
            via: 'PAGE',
            url: document.url,
            file: null,
          }),
        );
      }
    }
    return matches;
  }
}
