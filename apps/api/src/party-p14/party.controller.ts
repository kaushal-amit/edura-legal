import { Controller, ForbiddenException, Get, NotFoundException, Param, Put } from '@nestjs/common';
import { z } from 'zod';
import { and, contracts, eq, getDb, matters, sql, workspacePartyDefaults } from '@edura/db';
import {
  cleanPartyName, PutContractPartySchema, PutMatterPartySchema, PutWorkspacePartySchema, readReviewParams,
  type PartyContextDTO, type PartyInput,
} from '@edura/shared';
import { AccessService, assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { wallBlocks } from '../common/screening.js';
import { Auth, isAdminRole, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import { ContractsService } from '../contracts/contracts.service.js';

type MatterRow = typeof matters.$inferSelect;
type ContractRow = typeof contracts.$inferSelect;

const own = (name: string, role: PartyInput['role'], roleOther: string): PartyInput | null =>
  name.trim() || role ? { name, role: role ?? null, roleOther: role === 'other' ? roleOther : '' } : null;

/**
 * Phase 14 — P1: "We act for". Reads and writes the party on matters, contracts and the workspace default, and
 * resolves the effective party of a contract, matter or Assist thread (the chip shown on their headers).
 *   GET /party/:kind/:id   (kind = contract | matter | thread; workspace: GET /party/workspace)
 *   PUT /party/contract/:id, PUT /party/matter/:id, PUT /party/workspace
 */
@Controller('party')
export class PartyController {
  constructor(private readonly access: AccessService, private readonly contractsSvc: ContractsService, private readonly audit: AuditService) {}

  private async matter(auth: AuthContext, id: string, need: 'view' | 'edit'): Promise<{ m: MatterRow; canEdit: boolean }> {
    assertUuid(id, 'Matter');
    const [m] = await getDb().select().from(matters).where(and(eq(matters.id, id), eq(matters.workspaceId, auth.workspace.id))).limit(1);
    if (!m || await wallBlocks(auth, 'matter', m.id)) throw new NotFoundException('Matter not found');
    const p = await this.access.resource(auth, 'matter', m.id, m.ownerId, need, 'Matter');
    return { m, canEdit: p !== 'view' && auth.role !== 'viewer' && auth.role !== 'guest' };
  }

  private async workspaceDTO(auth: AuthContext): Promise<PartyContextDTO> {
    const [w] = await getDb().select().from(workspacePartyDefaults).where(eq(workspacePartyDefaults.workspaceId, auth.workspace.id)).limit(1);
    const eff = await ai().workspaceDefaultParty(auth.workspace.id);
    return {
      kind: 'workspace', id: auth.workspace.id, actingFor: eff,
      own: w ? own(w.entityName, w.ourRole ?? null, w.ourRoleOther) : null, inherited: null,
      detectedParties: [], confirmed: !!eff, promptDismissed: false, canEdit: isAdminRole(auth.role),
    };
  }

  private async matterDTO(auth: AuthContext, m: MatterRow, canEdit: boolean): Promise<PartyContextDTO> {
    const mine = ai().matterOwnParty(m);
    const inherited = await ai().workspaceDefaultParty(auth.workspace.id);
    return {
      kind: 'matter', id: m.id, actingFor: mine ?? inherited,
      own: own(m.clientParty, m.ourRole ?? null, m.ourRoleOther), inherited,
      detectedParties: [], confirmed: !!(m.clientParty.trim() || m.ourRole), promptDismissed: (m.metadata as Record<string, unknown>)?.partyPromptDismissed === true,
      canEdit, clientName: m.clientName,
    };
  }

  private async contractDTO(auth: AuthContext, c: ContractRow, canEdit: boolean): Promise<PartyContextDTO> {
    const inherited = await ai().inheritedContractParty(c);
    const mine = ai().contractOwnParty(c);
    return {
      kind: 'contract', id: c.id, actingFor: mine ?? inherited,
      own: own(c.ourParty, c.ourRole ?? null, c.ourRoleOther), inherited,
      detectedParties: c.detectedParties ?? [], confirmed: c.ourPartyConfirmed,
      promptDismissed: (c.metadata as Record<string, unknown>)?.partyPromptDismissed === true, canEdit,
    };
  }

  @Get('workspace')
  async getWorkspace(@Auth() auth: AuthContext): Promise<PartyContextDTO> {
    return this.workspaceDTO(auth);
  }

  @Put('workspace')
  async putWorkspace(@Auth() auth: AuthContext, @ZBody(PutWorkspacePartySchema) body: z.infer<typeof PutWorkspacePartySchema>): Promise<PartyContextDTO> {
    if (!isAdminRole(auth.role)) throw new ForbiddenException('Only an admin can set the workspace default party');
    const db = getDb();
    if (!body.name) {
      await db.delete(workspacePartyDefaults).where(eq(workspacePartyDefaults.workspaceId, auth.workspace.id));
    } else {
      const v = { entityName: body.name, ourRole: body.role, ourRoleOther: body.role === 'other' ? body.roleOther : '', updatedBy: auth.user.id, updatedAt: new Date() };
      await db.insert(workspacePartyDefaults).values({ workspaceId: auth.workspace.id, ...v })
        .onConflictDoUpdate({ target: workspacePartyDefaults.workspaceId, set: v });
    }
    await this.audit.log(auth, 'workspace.party_update', { type: 'workspace', id: auth.workspace.id }, { set: !!body.name, role: body.role });
    return this.workspaceDTO(auth);
  }

  @Get(':kind/:id')
  async get(@Auth() auth: AuthContext, @Param('kind') kind: string, @Param('id') id: string): Promise<PartyContextDTO> {
    if (kind === 'matter') {
      const { m, canEdit } = await this.matter(auth, id, 'view');
      return this.matterDTO(auth, m, canEdit);
    }
    if (kind === 'contract') {
      const { contract, permission } = await this.contractsSvc.contract(auth, id, 'view');
      return this.contractDTO(auth, contract, permission !== 'view');
    }
    if (kind === 'thread') {
      const { thread } = await this.access.thread(auth, id, 'view');
      const scope = await ai().resolveContextParty({ workspaceId: auth.workspace.id, threadId: thread.id, context: thread.context ?? null });
      return {
        kind: 'thread', id: thread.id, actingFor: scope.actingFor, own: null, inherited: scope.actingFor,
        detectedParties: [], confirmed: !!scope.actingFor, promptDismissed: false, canEdit: false,
        // Where to set the party when it is unknown (the UI links to the contract or matter).
        contractId: scope.contractId, matterId: scope.matterId,
      };
    }
    throw new NotFoundException('Unknown resource kind');
  }

  @Put('matter/:id')
  async putMatter(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(PutMatterPartySchema.extend({ dismiss: z.boolean().optional() })) body: PartyInput & { dismiss?: boolean }): Promise<PartyContextDTO> {
    const { m } = await this.matter(auth, id, 'edit');
    const db = getDb();
    if (body.dismiss) {
      await db.update(matters).set({ metadata: sql`${matters.metadata} || '{"partyPromptDismissed": true}'::jsonb` }).where(eq(matters.id, m.id));
    } else {
      await db.update(matters).set({
        clientParty: body.name, ourRole: body.role, ourRoleOther: body.role === 'other' ? body.roleOther : '', updatedAt: new Date(),
      }).where(eq(matters.id, m.id));
      await this.audit.log(auth, 'matter.party_update', { type: 'matter', id: m.id }, { role: body.role, named: !!body.name });
    }
    const [fresh] = await db.select().from(matters).where(eq(matters.id, m.id));
    return this.matterDTO(auth, fresh!, true);
  }

  @Put('contract/:id')
  async putContract(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(PutContractPartySchema) body: z.infer<typeof PutContractPartySchema>): Promise<PartyContextDTO> {
    const { contract: c } = await this.contractsSvc.contract(auth, id, 'edit');
    const db = getDb();
    if (body.dismiss) {
      await db.update(contracts).set({ metadata: sql`${contracts.metadata} || '{"partyPromptDismissed": true}'::jsonb` }).where(eq(contracts.id, c.id));
    } else {
      const name = cleanPartyName(body.name);
      // Keep the Phase 7 review parameter in step, so the review setup shows the same party.
      const meta = (c.metadata ?? {}) as Record<string, unknown>;
      const params = readReviewParams(meta.reviewParams);
      await db.update(contracts).set({
        ourParty: name, ourRole: name ? body.role : null, ourRoleOther: name && body.role === 'other' ? body.roleOther : '',
        ourPartySource: name ? 'user' : null, ourPartyConfirmed: !!name,
        ...(meta.reviewParams ? { metadata: { ...meta, reviewParams: { ...params, party: name } } } : {}),
        updatedAt: new Date(),
      }).where(eq(contracts.id, c.id));
      await this.audit.log(auth, 'contract.party_update', { type: 'contract', id: c.id }, { role: body.role, named: !!name });
    }
    const [fresh] = await db.select().from(contracts).where(eq(contracts.id, c.id));
    return this.contractDTO(auth, fresh!, true);
  }
}
