import { timingSafeEqual } from 'node:crypto';
import { Controller, Get, Logger, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { METRICS_CONTENT_TYPE, metricsText } from '@edura/observability';
import { Public } from '../common/types.js';

function tokenMatches(header: string | undefined, token: string): boolean {
  const expected = Buffer.from(`Bearer ${token}`);
  const given = Buffer.from(header ?? '');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * Prometheus scrape endpoint at GET /api/metrics. When METRICS_TOKEN is set, scrapers must send
 * `Authorization: Bearer <METRICS_TOKEN>`. Under NODE_ENV=production the endpoint answers 404 unless METRICS_TOKEN is set.
 * Keep the endpoint on a private network either way.
 */
@Controller()
export class MetricsController {
  private readonly logger = new Logger('Metrics');
  private warned = false;

  @Public()
  @Get('metrics')
  async metrics(@Req() req: Request, @Res() res: Response): Promise<void> {
    const token = process.env.METRICS_TOKEN?.trim();
    // Phase 11 — S1 (F17): in production the endpoint is never public. Without METRICS_TOKEN it is switched off.
    if (!token) {
      if (process.env.NODE_ENV === 'production') {
        res.status(404).json({ error: { type: 'not_found', message: 'metrics are disabled: set METRICS_TOKEN to enable them' } });
        return;
      }
      if (!this.warned) {
        this.warned = true;
        this.logger.warn('METRICS_TOKEN is not set: /api/metrics is public (development only; production refuses to serve it)');
      }
    }
    if (token && !tokenMatches(req.headers.authorization, token)) {
      res.status(401).json({ error: { type: 'unauthorized', message: 'metrics token required' } });
      return;
    }
    res.setHeader('Content-Type', METRICS_CONTENT_TYPE);
    res.send(await metricsText());
  }
}
