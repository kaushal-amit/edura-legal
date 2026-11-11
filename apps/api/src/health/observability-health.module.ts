import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { registerDefaultMetrics } from '@edura/observability';
import { HttpMetricsInterceptor } from './http-metrics.interceptor.js';
import { MetricsController } from './metrics.controller.js';
import { ProbesController } from './probes.controller.js';

/**
 * Liveness, readiness, Prometheus metrics and HTTP timing. Import it in AppModule. It does not replace the existing
 * HealthController (GET /api/health).
 */
@Module({
  controllers: [ProbesController, MetricsController],
  providers: [{ provide: APP_INTERCEPTOR, useClass: HttpMetricsInterceptor }],
})
export class ObservabilityHealthModule {
  constructor() {
    registerDefaultMetrics();
  }
}
