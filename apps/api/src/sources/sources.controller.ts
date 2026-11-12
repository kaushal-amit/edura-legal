import {
  Controller, ForbiddenException, Get, HttpCode, NotFoundException, Param, Post,
} from '@nestjs/common';
import { z } from 'zod';
import { KNOWLEDGE_SOURCE_IDS, type KnowledgeSourceId, type SourceDTO } from '@edura/shared';
import type { SourceResult } from '@edura/sources';
import { AuditService } from '../common/audit.service.js';
import { sources } from '../common/lazy.js';
import { AllowViewer, Auth, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';

const SearchSchema = z.object({ query: z.string().trim().min(1).max(1000), limit: z.number().int().min(1).max(25).optional() });

@Controller('sources')
export class SourcesController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  async list(@Auth() auth: AuthContext): Promise<SourceDTO[]> {
    const enabled = auth.workspace.settings?.enabledSources ?? [];
    const list = sources().listSources();
    // Phase 8 — S (Q7): reachability (cached 10 minutes in the sources package), so pickers show an outage as unavailable.
    const health = await Promise.all(list.map((s) => sources().sourceHealth(s.id).catch(() => ({ ok: true, message: null }))));
    return list.map((s, i) => ({
      id: s.id, name: s.name, description: s.description, jurisdiction: s.jurisdiction,
      enabled: enabled.includes(s.id), configured: s.configured(),
      reachable: health[i]!.ok, issue: health[i]!.message,
    }));
  }

  /** A read-only lookup (allowed for viewers), audited as `source.query`. */
  @Post(':id/search')
  @AllowViewer()
  @HttpCode(200)
  async search(
    @Auth() auth: AuthContext, @Param('id') id: string,
    @ZBody(SearchSchema) body: z.infer<typeof SearchSchema>,
  ): Promise<SourceResult[]> {
    if (!(KNOWLEDGE_SOURCE_IDS as readonly string[]).includes(id)) throw new NotFoundException('Unknown knowledge source');
    const sourceId = id as KnowledgeSourceId;
    if (!(auth.workspace.settings?.enabledSources ?? []).includes(sourceId)) {
      throw new ForbiddenException('This knowledge source is not enabled for your workspace');
    }
    const source = sources().getSource(sourceId);
    if (!source) throw new NotFoundException('Unknown knowledge source');
    const results = source.configured() ? await source.search(body.query, { limit: body.limit ?? 10 }) : [];
    await this.audit.log(auth, 'source.query', { type: 'source', id: sourceId }, { query: body.query.slice(0, 200), results: results.length });
    return results;
  }
}
