// Phase 8 — S (Q9): answers a connector confirm card shown in an Assist stream. Only the person whose turn is waiting.
import { Controller, HttpCode, NotFoundException, Param, Post } from '@nestjs/common';
import type { z } from 'zod';
import { ConnectorConfirmDecisionSchema } from '@edura/shared';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { AllowViewer, Auth, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';

@Controller('assist/connector-confirmations')
export class AssistConfirmController {
  constructor(private readonly audit: AuditService) {}

  @Post(':id')
  @AllowViewer()
  @HttpCode(204)
  async decide(
    @Auth() auth: AuthContext, @Param('id') id: string,
    @ZBody(ConnectorConfirmDecisionSchema) body: z.infer<typeof ConnectorConfirmDecisionSchema>,
  ): Promise<void> {
    const rec = await ai().getAssistConfirmation(id);
    if (!rec || rec.userId !== auth.user.id || rec.workspaceId !== auth.workspace.id) throw new NotFoundException('This confirmation has expired');
    if (!(await ai().decideAssistConfirmation(id, body.decision))) throw new NotFoundException('This confirmation has expired or was already answered');
    await this.audit.log(auth, 'connector.confirm', { type: 'connector', id: rec.connectorId }, { connector: rec.connector, tool: rec.tool, decision: body.decision, surface: 'assist' });
  }
}
