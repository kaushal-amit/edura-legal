// Phase 11 — B5: access to the targets of guardrails and simulations (custom agents and workflows).
import { ForbiddenException, Injectable } from '@nestjs/common';
import { workflows } from '@edura/db';
import type { CustomAgentLevel } from '@edura/shared';
import { AccessService } from '../common/access.service.js';
import { ai } from '../common/lazy.js';
import type { AuthContext } from '../common/types.js';
import { AgentBuilderService, atLeast, type AgentRow } from '../agent-builder/agent-builder.service.js';

export type TargetType = 'custom_agent' | 'workflow';
export type Target =
  | { type: 'custom_agent'; id: string; row: AgentRow; name: string; canEdit: boolean; level: CustomAgentLevel }
  | { type: 'workflow'; id: string; row: typeof workflows.$inferSelect; name: string; canEdit: boolean };

@Injectable()
export class GuardrailTargets {
  constructor(private readonly agents: AgentBuilderService, private readonly access: AccessService) {}

  /** The target, when the caller can at least see it ('view') or change it ('edit'). 404 / 403 otherwise. */
  async load(auth: AuthContext, type: TargetType, id: string, need: 'view' | 'edit'): Promise<Target> {
    const author = auth.role !== 'viewer' && auth.role !== 'guest';
    if (need === 'edit' && !author) throw new ForbiddenException('Your role cannot change agents or workflows');
    if (type === 'custom_agent') {
      const { row, access } = await this.agents.require(auth, id, need === 'edit' ? 'edit' : 'view');
      return { type, id: row.id, row, name: row.name, level: access.level, canEdit: author && atLeast(access.level, 'edit') };
    }
    const { workflow, permission } = await this.access.workflow(auth, id, need === 'edit' ? 'edit' : 'view');
    const canEdit = author && workflow.workspaceId !== null && permission !== 'view';
    return { type, id: workflow.id, row: workflow, name: workflow.name, canEdit };
  }

  /** Simulations run models (credits): the caller's role must be allowed to run agents. */
  assertMayRun(auth: AuthContext): void {
    if (!ai().customAgentRoleMayRun(auth.role)) throw new ForbiddenException('Your role cannot run agents');
  }
}
