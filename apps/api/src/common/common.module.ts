import { Global, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { AccessService } from './access.service.js';
import { AuditService } from './audit.service.js';
import { IpAllowlistGuard, RolesGuard, SessionGuard } from './guards.js';
import { GuestGuard } from './guest.guard.js';
import { AllExceptionsFilter } from './http-exception.filter.js';
import { SseService } from './sse.service.js';

@Global()
@Module({
  providers: [
    AccessService,
    AuditService,
    SseService,
    // Order matters: session → IP allow-list → roles → guest restrictions.
    { provide: APP_GUARD, useClass: SessionGuard },
    { provide: APP_GUARD, useClass: IpAllowlistGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
    { provide: APP_GUARD, useClass: GuestGuard },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
  exports: [AccessService, AuditService, SseService],
})
export class CommonModule {}
