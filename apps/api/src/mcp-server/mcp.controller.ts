// Phase 11 — B2: the MCP endpoint (Streamable HTTP, stateless). Each POST builds a server whose tools are bound to
// the token's member and scopes, answers with JSON, and is discarded. GET (server-initiated stream) and DELETE
// (session end) are not used by a stateless server: 405.
import { Controller, Delete, Get, Logger, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { IncomingMessage } from 'node:http';
import type { Response } from 'express';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { McpScope } from '@edura/shared';
import { Public } from '../common/types.js';
import { McpAuthGuard, type McpRequest } from './mcp-auth.guard.js';
import { McpToolsService } from './mcp-tools.service.js';
import type { McpPrincipal } from './oauth.service.js';

const INSTRUCTIONS = 'Edura Legal answers legal questions with citations, using the signed-in user\'s Edura workspace: '
  + 'public legal knowledge sources (list_sources, ask_source, ask) and Vault document projects (list_vaults, ask_vault). '
  + 'Every answer cites its sources with links back to Edura; keep the citations when you quote an answer.';

const uuid = z.string().uuid();

@Public()
@UseGuards(McpAuthGuard)
@Controller('mcp')
export class McpController {
  private readonly logger = new Logger('Mcp');
  constructor(private readonly tools: McpToolsService) {}

  private build(p: McpPrincipal): McpServer {
    const server = new McpServer({ name: 'edura-legal', title: 'Edura Legal', version: '1.0.0' }, { instructions: INSTRUCTIONS });
    const allowed = (scope: McpScope) => p.scopes.includes(scope);
    const t = this.tools;
    const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
    const asking = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true };

    if (allowed('edura.assist')) {
      server.registerTool('ask', {
        title: 'Ask Edura',
        description: 'Ask a legal question. Edura researches the enabled public legal knowledge sources (and, optionally, up to two Vault projects) and answers with numbered citations linking back to Edura. The question is saved as a thread in the user\'s Edura history.',
        inputSchema: {
          question: z.string().min(1).max(20_000).describe('The question, with any facts that matter.'),
          vault_project_ids: z.array(uuid).max(2).optional().describe('Vault project ids (from list_vaults) to search as well.'),
          sources: z.array(z.string().max(40)).max(5).optional().describe('Knowledge source ids (from list_sources). Omit for every enabled source except web search; [] for none (Vault only).'),
        },
        annotations: asking,
      }, (args) => t.call(p, 'ask', 'edura.assist', args, () => t.ask(p, args)));

      server.registerTool('ask_source', {
        title: 'Ask one knowledge source',
        description: 'Ask a question answered only from one public legal knowledge source (an id from list_sources), with citations.',
        inputSchema: {
          source_id: z.string().min(1).max(40).describe('Knowledge source id from list_sources.'),
          question: z.string().min(1).max(20_000),
        },
        annotations: asking,
      }, (args) => t.call(p, 'ask_source', 'edura.assist', args, () => t.askSource(p, args)));

      server.registerTool('list_sources', {
        title: 'List knowledge sources',
        description: 'List the public legal knowledge sources enabled in the user\'s Edura workspace (ids for ask_source and ask).',
        inputSchema: {},
        annotations: readOnly,
      }, (args) => t.call(p, 'list_sources', 'edura.assist', args, async () => t.listSources(p)));
    }

    if (allowed('edura.vault')) {
      server.registerTool('list_vaults', {
        title: 'List Vault projects',
        description: 'List the Edura Vault projects (document collections) the user can access, with ids for ask_vault.',
        inputSchema: { query: z.string().max(200).optional().describe('Filter by name or description.') },
        annotations: readOnly,
      }, (args) => t.call(p, 'list_vaults', 'edura.vault', args, () => t.listVaults(p, args.query)));

      server.registerTool('ask_vault', {
        title: 'Ask a Vault project',
        description: 'Ask a question answered from the documents in one Vault project, with citations to the documents (links open them in Edura).',
        inputSchema: {
          project_id: uuid.describe('Vault project id from list_vaults.'),
          question: z.string().min(1).max(20_000),
        },
        annotations: asking,
      }, (args) => t.call(p, 'ask_vault', 'edura.vault', args, () => t.askVault(p, args)));
    }
    return server;
  }

  @Post()
  async post(@Req() req: McpRequest, @Res() res: Response): Promise<void> {
    const server = this.build(req.mcp!);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { void transport.close(); void server.close(); });
    try {
      await server.connect(transport);
      // The SDK reads req.auth as its own AuthInfo; ours is the Edura AuthContext, so hand it a plain request.
      await transport.handleRequest(req as unknown as IncomingMessage, res, req.body);
    } catch (err) {
      this.logger.error((err as Error)?.stack ?? String(err));
      if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal server error' }, id: null });
    }
  }

  @Get()
  get(@Res() res: Response): void {
    res.status(405).setHeader('Allow', 'POST').json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed: this server is stateless; use POST.' }, id: null });
  }

  @Delete()
  del(@Res() res: Response): void {
    res.status(405).setHeader('Allow', 'POST').json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed: this server is stateless.' }, id: null });
  }
}
