// Phase 5 — Microsoft Teams bot: zod schemas and DTOs. Owned by agent L (docs/06-phase5-contracts.md).
import { z } from 'zod';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const TeamsInstallationSchema = z.object({
  /** Microsoft Entra tenant id (single-tenant bot registration). */
  tenantId: z.string().trim().regex(GUID, 'Paste the directory (tenant) id'),
  /** The Azure Bot's Microsoft App ID. */
  botAppId: z.string().trim().regex(GUID, 'Paste the Microsoft App ID'),
  /** Client secret of the bot's app registration. Required on first setup; omit to keep the stored one. */
  botSecret: z.string().trim().min(8, 'Paste the client secret').max(512).optional(),
  actingUserId: z.string().uuid().nullable(),
  defaultProjectIds: z.array(z.string().uuid()).max(20).default([]),
  enabled: z.boolean().default(true),
});
export type TeamsInstallationInput = z.infer<typeof TeamsInstallationSchema>;

export interface TeamsInstallationDTO {
  configured: boolean;
  tenantId: string | null;
  botAppId: string | null;
  actingUser: { id: string; name: string; email: string } | null;
  defaultProjects: Array<{ id: string; name: string }>;
  enabled: boolean;
  /** Messaging endpoint to paste into the Azure Bot's Configuration page. */
  messagingEndpoint: string;
  /** True when the endpoint is HTTPS (Azure Bot Service requires it). */
  endpointIsHttps: boolean;
  lastActivityAt: string | null;
  updatedAt: string | null;
}

export const TeamsManifestQuerySchema = z.object({
  name: z.string().trim().min(1).max(30).default('Edura Legal'),
});

/** Teams activities processed per minute per IP before the endpoint answers 429. */
export const TEAMS_ACTIVITY_LIMIT_PER_MINUTE = 600;
