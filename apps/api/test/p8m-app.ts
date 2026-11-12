// Phase 8 — M test app: AppModule + PublicApiModule + P8MModule (email, cost). Nest de-duplicates modules, so this works
// whether or not AppModule already registers them.
import { createRequire } from 'node:module';
import { Module, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';

const require = createRequire(import.meta.url);

export async function createP8MApp(): Promise<INestApplication> {
  const { AppModule } = require('../dist/app.module.js') as typeof import('../src/app.module.js');
  const { PublicApiModule } = require('../dist/public-api/public-api.module.js') as typeof import('../src/public-api/public-api.module.js');
  const { P8MModule } = require('../dist/p8-m/p8-m.module.js') as typeof import('../src/p8-m/p8-m.module.js');
  class TestRoot {}
  Module({ imports: [AppModule, PublicApiModule, P8MModule] })(TestRoot);
  const app = await NestFactory.create<NestExpressApplication>(TestRoot, { logger: false, rawBody: true });
  app.setGlobalPrefix('api');
  app.use(cookieParser());
  app.useBodyParser('json', { limit: '2mb' });
  app.useBodyParser('urlencoded', { extended: false, limit: '1mb' });
  await app.init();
  return app;
}
