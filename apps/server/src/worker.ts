import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { loadAppConfig } from './common/config/app-config.js';
import { exitOnCrash } from './common/observability/crash.js';
import { WorkerModule } from './worker.module.js';

const config = loadAppConfig();
const app = await NestFactory.createApplicationContext(WorkerModule.forRoot(config), {
  bufferLogs: true,
});
app.useLogger(app.get(Logger));
exitOnCrash(app, 'qa-worker');
app.enableShutdownHooks();
await app.init();
