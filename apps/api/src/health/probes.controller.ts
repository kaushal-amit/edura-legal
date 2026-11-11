import { Controller, Get, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '../common/types.js';
import { checkDependencies } from './dependencies.js';

/**
 * Kubernetes probes. The existing GET /api/health (HealthController) stays as it is for the web app and older
 * checks. Liveness only proves the process answers. Readiness also needs Postgres and Redis, and returns 503 when either is down.
 */
@Controller('health')
export class ProbesController {
  @Public()
  @Get('live')
  live(): { ok: true } {
    return { ok: true };
  }

  @Public()
  @Get('ready')
  async ready(@Res({ passthrough: true }) res: Response): Promise<{ ok: boolean; db: boolean; redis: boolean }> {
    const deps = await checkDependencies();
    const ok = deps.db && deps.redis;
    if (!ok) res.status(503);
    return { ok, ...deps };
  }
}
