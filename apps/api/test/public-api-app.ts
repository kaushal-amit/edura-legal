// Boots the compiled API (dist/) with the Phase 6 PublicApiModule, whether or not AppModule registers it yet
// (Nest de-duplicates modules, so importing it twice is harmless). Mirrors createApp() in app.factory.ts.
import { createRequire } from 'node:module';
import { Module, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';

const require = createRequire(import.meta.url);

export async function createPublicApiApp(): Promise<INestApplication> {
  const { AppModule } = require('../dist/app.module.js') as typeof import('../src/app.module.js');
  const { PublicApiModule } = require('../dist/public-api/public-api.module.js') as typeof import('../src/public-api/public-api.module.js');
  class TestRoot {}
  Module({ imports: [AppModule, PublicApiModule] })(TestRoot);
  const app = await NestFactory.create<NestExpressApplication>(TestRoot, { logger: false, rawBody: true });
  app.setGlobalPrefix('api');
  app.use(cookieParser());
  app.useBodyParser('json', { limit: '2mb' });
  app.useBodyParser('urlencoded', { extended: false, limit: '1mb' });
  await app.init();
  return app;
}
