import { timingSafeEqual } from 'node:crypto';
import { Controller, Get, Req, Res } from '@nestjs/common';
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
 * `Authorization: Bearer <METRICS_TOKEN>`. Keep the endpoint on a private network either way.
 */
@Controller()
export class MetricsController {
  @Public()
  @Get('metrics')
  async metrics(@Req() req: Request, @Res() res: Response): Promise<void> {
    const token = process.env.METRICS_TOKEN?.trim();
    if (token && !tokenMatches(req.headers.authorization, token)) {
      res.status(401).json({ error: { type: 'unauthorized', message: 'metrics token required' } });
      return;
    }
    res.setHeader('Content-Type', METRICS_CONTENT_TYPE);
    res.send(await metricsText());
  }
}
