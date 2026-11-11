import { ConflictException } from '@nestjs/common';
import { and, clientMatterAcks, clientMatters, clientMatterTags, count, eq, getDb, governanceSettings, messages } from '@edura/db';
import { CLIENT_MATTER_REQUIRED, CLIENT_POLICY_ACK_REQUIRED, RECYCLE_DEFAULT_DAYS, type ClientMatterGateDTO } from '@edura/shared';
import type { AuthContext } from '../common/types.js';
import { toClientMatterDTO } from './controls.js';

// Phase 7 — C6: the first-query gate. Plain functions (no DI) so the threads controller can call it directly.

export async function loadGovernance(workspaceId: string) {
  const [g] = await getDb().select().from(governanceSettings).where(eq(governanceSettings.workspaceId, workspaceId)).limit(1);
  return {
    requireClientMatter: g?.requireClientMatter ?? false,
    requireAck: g?.requireAck ?? false,
    policyText: g?.policyText ?? '',
    policyVersion: g?.policyVersion ?? 1,
    recycleDays: g?.recycleDays ?? RECYCLE_DEFAULT_DAYS,
  };
}

/** The gate state for a thread, ignoring whether it is the first query. */
export async function resolveGate(auth: Pick<AuthContext, 'user' | 'workspace'>, threadId: string): Promise<ClientMatterGateDTO> {
  const db = getDb();
  const gov = await loadGovernance(auth.workspace.id);
  const [tag] = await db.select({ cm: clientMatters }).from(clientMatterTags)
    .innerJoin(clientMatters, eq(clientMatters.id, clientMatterTags.clientMatterId))
    .where(and(eq(clientMatterTags.resourceType, 'thread'), eq(clientMatterTags.resourceId, threadId))).limit(1);
  const tagged = tag ? toClientMatterDTO(tag.cm) : null;
  let acknowledged = false;
  if (tagged && gov.requireAck) {
    const [a] = await db.select({ id: clientMatterAcks.id }).from(clientMatterAcks).where(and(
      eq(clientMatterAcks.userId, auth.user.id), eq(clientMatterAcks.clientMatterId, tagged.id), eq(clientMatterAcks.policyVersion, gov.policyVersion))).limit(1);
    acknowledged = !!a;
  }
  const policyText = tagged ? (tagged.policyText?.trim() || gov.policyText.trim() || null) : (gov.policyText.trim() || null);
  const ackRequired = gov.requireAck && !!policyText;
  const state: ClientMatterGateDTO['state'] =
    gov.requireClientMatter && !tagged ? 'client_matter_required'
      : ackRequired && !acknowledged ? 'ack_required' : 'ok';
  return { required: gov.requireClientMatter, tagged, ackRequired, acknowledged: ackRequired ? acknowledged : true, policyText, state };
}

/**
 * Server-side enforcement for the first Assist query of a thread. Throws 409 with details.code
 * CLIENT_MATTER_REQUIRED or CLIENT_POLICY_ACK_REQUIRED. A thread that already has messages is never blocked.
 */
export async function assertClientMatterGate(auth: Pick<AuthContext, 'user' | 'workspace'>, threadId: string): Promise<void> {
  const gov = await loadGovernance(auth.workspace.id);
  if (!gov.requireClientMatter && !gov.requireAck) return;
  const [prior] = await getDb().select({ n: count() }).from(messages).where(eq(messages.threadId, threadId));
  if ((prior?.n ?? 0) > 0) return;
  const gate = await resolveGate(auth, threadId);
  if (gate.state === 'client_matter_required') {
    throw new ConflictException({ message: 'Choose a client and matter number before your first question in this thread.', details: { code: CLIENT_MATTER_REQUIRED } });
  }
  if (gate.state === 'ack_required') {
    throw new ConflictException({ message: 'Acknowledge the client AI policy before your first question in this thread.', details: { code: CLIENT_POLICY_ACK_REQUIRED, policyText: gate.policyText } });
  }
}
