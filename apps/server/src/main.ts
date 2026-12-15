import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module.js';
import { configureApp } from './bootstrap.js';
import { loadAppConfig } from './common/config/app-config.js';
import { exitOnCrash } from './common/observability/crash.js';

const config = loadAppConfig();
const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot(config), {
  bufferLogs: true,
  // Webhook HMACs are computed over the exact raw body.
  rawBody: true,
});
app.useLogger(app.get(Logger));
exitOnCrash(app, 'qa-api');
configureApp(app, config);
await app.listen(config.apiPort);
app.get(Logger).log(`API listening on :${config.apiPort}`);
