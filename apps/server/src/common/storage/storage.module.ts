import { Global, Module } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { ARTIFACT_STORAGE, type ArtifactStorage } from './artifact-storage.js';
import { FileArtifactStorage } from './file-artifact-storage.js';
import { S3ArtifactStorage, s3ClientOf } from './s3-artifact-storage.js';

const storageOf = ({ artifacts }: AppConfig): ArtifactStorage =>
  artifacts.driver === 's3'
    ? new S3ArtifactStorage(s3ClientOf(artifacts), artifacts.bucket)
    : new FileArtifactStorage(artifacts.dir);

@Global()
@Module({
  providers: [{ provide: ARTIFACT_STORAGE, inject: [APP_CONFIG], useFactory: storageOf }],
  exports: [ARTIFACT_STORAGE],
})
export class StorageModule {}
