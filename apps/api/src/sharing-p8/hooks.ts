// Phase 8 — P: side effects of group membership changes on shares and spaces.
// Share resolution reads group membership live (no cache), so access granted through a group stops on the next
// request after someone leaves the group. Two things hold state and are refreshed here:
//  - open collaborative-document sessions: the collaboration server re-checks access on a 'reauth' event;
//  - SCIM guest links: a group mapped to a space as guests (spaces/guest-groups.ts).
import { Logger } from '@nestjs/common';
import { and, eq, getDb, shares } from '@edura/db';
import { publish } from '@edura/queue';
import { COLLAB_CHANNEL } from '../documents/ticket.js';
import { syncSpaceGuestGroups } from '../spaces/guest-groups.js';

const logger = new Logger('SharingP8');

/** Ask the collaboration server to re-check every open session on these documents. */
export async function reauthDocuments(documentIds: string[]): Promise<void> {
  for (const documentId of new Set(documentIds)) {
    await publish(COLLAB_CHANNEL, { type: 'reauth', documentId }).catch((err: unknown) => logger.warn(`collab reauth failed: ${(err as Error).message}`));
  }
}

/** Documents shared with this group (their open sessions must be re-checked when the group changes). */
async function groupDocuments(groupId: string): Promise<string[]> {
  const rows = await getDb().select({ id: shares.resourceId }).from(shares)
    .where(and(eq(shares.resourceType, 'document'), eq(shares.principalType, 'group'), eq(shares.principalId, groupId)));
  return rows.map((r) => r.id);
}

/** Call after a group's members changed (admin UI or SCIM). Never throws. */
export async function onGroupMembersChanged(workspaceId: string, groupIds: string[]): Promise<void> {
  for (const groupId of new Set(groupIds)) {
    try {
      await reauthDocuments(await groupDocuments(groupId));
      await syncSpaceGuestGroups(workspaceId, { groupId });
    } catch (err) {
      logger.warn(`group ${groupId} membership hook failed: ${(err as Error).message}`);
    }
  }
}

/**
 * Call before a group is deleted: releases the space guests it provisioned. Returns a function to call after the
 * delete, which re-checks open sessions on the documents the group could reach. Never throws.
 */
export async function beforeGroupDeleted(workspaceId: string, groupId: string): Promise<() => Promise<void>> {
  try {
    await syncSpaceGuestGroups(workspaceId, { groupId, release: true });
    const docs = await groupDocuments(groupId);
    return () => reauthDocuments(docs);
  } catch (err) {
    logger.warn(`group ${groupId} delete hook failed: ${(err as Error).message}`);
    return async () => undefined;
  }
}

/** Call after a person left every group of a workspace (SCIM user removal): re-applies all guest links. Never throws. */
export async function onWorkspaceGroupsChanged(workspaceId: string): Promise<void> {
  try {
    await syncSpaceGuestGroups(workspaceId);
  } catch (err) {
    logger.warn(`guest link sync failed: ${(err as Error).message}`);
  }
}
