import { Injectable, Logger } from '@nestjs/common';
import { auditEvents, getDb } from '@edura/db';
import type { AuditAction } from '@edura/shared';
import type { AuthContext } from './types.js';

export interface AuditResource { type: string; id: string }

@Injectable()
export class AuditService {
  private readonly logger = new Logger('Audit');

  /** Writes an audit_events row. Never throws: auditing must not break the user action. */
  async log(
    auth: Pick<AuthContext, 'user' | 'workspace' | 'ip'>,
    action: AuditAction,
    resource?: AuditResource | null,
    metadata: Record<string, unknown> = {},
  ): Promise<void> {
    try {
      await getDb().insert(auditEvents).values({
        workspaceId: auth.workspace.id,
        userId: auth.user.id,
        action,
        resourceType: resource?.type ?? null,
        resourceId: resource?.id ?? null,
        metadata,
        ip: auth.ip,
      });
    } catch (err) {
      this.logger.error(`failed to write audit event ${action}: ${(err as Error).message}`);
    }
  }
}
