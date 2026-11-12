import { ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  and, documentComments, documents, documentSnapshots, eq, getDb, inArray, matters, memberships, projects, sessions, shares, sql, users,
  workspaces,
} from '@edura/db';
import { emitDomainEvent, publish } from '@edura/queue';
import {
  DOCUMENT_EVENT_WINDOW_MS,
  type DocNodeJSON, type DocumentCommentDTO, type DocumentDetailDTO, type DocumentPermission, type DocumentShareDTO,
  type DocumentSnapshotDTO, type DocumentSummaryDTO,
} from '@edura/shared';
import { AccessService, assertUuid, type Need, type Permission } from '../common/access.service.js';
import { ai } from '../common/lazy.js';
import { wallBlocks } from '../common/screening.js';
import type { AuthContext } from '../common/types.js';
import { COLLAB_CHANNEL } from './ticket.js';

export type DocumentRow = typeof documents.$inferSelect;
export type CommentRow = typeof documentComments.$inferSelect;
export type SnapshotRow = typeof documentSnapshots.$inferSelect;

const iso = (d: Date | string | null | undefined) => (d ? (d instanceof Date ? d : new Date(d)).toISOString() : null);

function satisfies(p: Permission, need: Need): boolean {
  if (p === 'owner' || p === 'admin') return true;
  return need === 'view' || (need === 'edit' && p === 'edit');
}

const rank = (p: Permission | null) => (p === 'owner' ? 4 : p === 'admin' ? 3 : p === 'edit' ? 2 : p === 'view' ? 1 : 0);

/** Events published to the collaboration server (see apps/collab/src/server.ts). */
export type CollabEvent =
  | { type: 'update'; documentId: string; update: string }
  | { type: 'reauth'; documentId: string }
  | { type: 'deleted'; documentId: string }
  | { type: 'stateless'; documentId: string; payload: Record<string, unknown> };

/**
 * Access rules, persistence and DTO builders for collaborative documents.
 *
 * Permission: ethical walls (via the document's project / matter) block everything; then owner, workspace admin,
 * an explicit `document` share; then inheritance from the linked Vault project (project edit → document edit,
 * project view → view) or matter (matter owner / admin / edit share → edit, view → view). The best grant wins.
 */
@Injectable()
export class DocumentsService {
  private readonly logger = new Logger('Documents');
  private readonly lastEvent = new Map<string, number>();

  constructor(private readonly access: AccessService) {}

  async permission(auth: AuthContext, d: DocumentRow): Promise<Permission | null> {
    if (d.workspaceId !== auth.workspace.id) return null;
    const direct = await this.access.permissionFor(auth, 'document', d.id, d.ownerId);
    if (direct === 'owner' || direct === 'admin' || direct === 'edit') return direct;
    if (!direct && (await wallBlocks(auth, 'document', d.id))) return null;
    let best: Permission | null = direct;
    if (d.projectId) {
      const viaProject = await this.access.project(auth, d.projectId, 'view').catch(() => null);
      const pp = viaProject?.permission ?? null;
      const inherited: Permission | null = pp ? (pp === 'view' ? 'view' : 'edit') : null;
      if (rank(inherited) > rank(best)) best = inherited;
    }
    if (rank(best) < rank('edit') && d.matterId) {
      const [m] = await getDb().select({ id: matters.id, ownerId: matters.ownerId }).from(matters)
        .where(and(eq(matters.id, d.matterId), eq(matters.workspaceId, auth.workspace.id))).limit(1);
      const mp = m ? await this.access.permissionFor(auth, 'matter', m.id, m.ownerId) : null;
      const inherited: Permission | null = mp ? (mp === 'view' ? 'view' : 'edit') : null;
      if (rank(inherited) > rank(best)) best = inherited;
    }
    return best;
  }

  async document(auth: AuthContext, id: string, need: Need = 'view'): Promise<{ doc: DocumentRow; permission: Permission }> {
    assertUuid(id, 'Document');
    const [doc] = await getDb().select().from(documents)
      .where(and(eq(documents.id, id), eq(documents.workspaceId, auth.workspace.id))).limit(1);
    if (!doc) throw new NotFoundException('Document not found');
    const permission = await this.permission(auth, doc);
    if (!permission) throw new NotFoundException('Document not found');
    if (!satisfies(permission, need)) throw new ForbiddenException(`You do not have ${need} access to this document`);
    return { doc, permission };
  }

  async visible(auth: AuthContext, rows: DocumentRow[]): Promise<Array<{ doc: DocumentRow; permission: Permission }>> {
    const out: Array<{ doc: DocumentRow; permission: Permission }> = [];
    for (const d of rows) {
      const p = await this.permission(auth, d);
      if (p) out.push({ doc: d, permission: p });
    }
    return out;
  }

  /**
   * Rebuilds the AuthContext behind a collaboration ticket (session still valid, user active, still a member)
   * and returns the caller's current permission on the document, or null.
   */
  async collabPermission(a: { documentId: string; userId: string; workspaceId: string; sessionId: string }): Promise<{ permission: Permission; auth: AuthContext } | null> {
    const db = getDb();
    const [row] = await db.select({ session: sessions, user: users, workspace: workspaces, role: memberships.role })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .innerJoin(workspaces, eq(workspaces.id, sessions.workspaceId))
      .innerJoin(memberships, and(eq(memberships.userId, sessions.userId), eq(memberships.workspaceId, sessions.workspaceId)))
      .where(eq(sessions.id, a.sessionId)).limit(1);
    if (!row || row.user.id !== a.userId || row.workspace.id !== a.workspaceId) return null;
    if (row.session.expiresAt.getTime() <= Date.now() || !row.user.active) return null;
    const auth: AuthContext = { sessionId: a.sessionId, user: row.user, workspace: row.workspace, role: row.role, ip: null };
    const [doc] = await db.select().from(documents).where(and(eq(documents.id, a.documentId), eq(documents.workspaceId, a.workspaceId))).limit(1);
    if (!doc) return null;
    const permission = await this.permission(auth, doc);
    if (!permission) return null;
    // Viewers (workspace role) are read-only everywhere.
    return { permission: auth.role === 'viewer' && permission !== 'view' ? 'view' : permission, auth };
  }

  // ───────────────────────── Persistence ─────────────────────────

  /**
   * Applies a server-side change to the stored Yjs state under a row lock and bumps the version. The change is
   * also published to the collaboration server, which applies it to the live document (CRDT merge: concurrent
   * edits from connected clients are kept).
   */
  async mutate(documentId: string, change: (doc: import('@edura/ai').DocumentYDoc) => void): Promise<{ version: number; text: string }> {
    const result = await getDb().transaction(async (tx) => {
      const [row] = await tx.select().from(documents).where(eq(documents.id, documentId)).for('update');
      if (!row) throw new NotFoundException('Document not found');
      const next = ai().changeYDoc(row.ydoc, change);
      const [saved] = await tx.update(documents).set({
        ydoc: next.state, contentText: next.text, version: sql`${documents.version} + 1`, updatedAt: new Date(),
      }).where(eq(documents.id, documentId)).returning({ version: documents.version });
      return { update: next.update, version: saved!.version, text: next.text };
    });
    await this.publishCollab({ type: 'update', documentId, update: result.update.toString('base64') });
    return { version: result.version, text: result.text };
  }

  async publishCollab(e: CollabEvent): Promise<void> {
    await publish(COLLAB_CHANNEL, e as unknown as Record<string, unknown>).catch((err) => this.logger.warn(`collab publish failed: ${(err as Error).message}`));
  }

  /** `document.updated`: at most once a window per document, unless forced (snapshot / restore / import). */
  async emitUpdated(d: Pick<DocumentRow, 'id' | 'workspaceId' | 'title'>, version: number, reason: string, force = false): Promise<void> {
    const now = Date.now();
    const last = this.lastEvent.get(d.id) ?? 0;
    if (!force && now - last < DOCUMENT_EVENT_WINDOW_MS) return;
    this.lastEvent.set(d.id, now);
    if (this.lastEvent.size > 5000) this.lastEvent.delete(this.lastEvent.keys().next().value!);
    await emitDomainEvent(d.workspaceId, 'document.updated', { type: 'document', id: d.id }, { title: d.title, version, reason });
  }

  // ───────────────────────── DTOs ─────────────────────────

  private async names(rows: DocumentRow[]) {
    const db = getDb();
    const userIds = [...new Set(rows.map((r) => r.ownerId))];
    const projectIds = [...new Set(rows.map((r) => r.projectId).filter((x): x is string => !!x))];
    const matterIds = [...new Set(rows.map((r) => r.matterId).filter((x): x is string => !!x))];
    const [u, p, m] = await Promise.all([
      userIds.length ? db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, userIds)) : [],
      projectIds.length ? db.select({ id: projects.id, name: projects.name }).from(projects).where(inArray(projects.id, projectIds)) : [],
      matterIds.length ? db.select({ id: matters.id, name: matters.name }).from(matters).where(inArray(matters.id, matterIds)) : [],
    ]);
    return {
      users: new Map(u.map((x) => [x.id, x.name])),
      projects: new Map(p.map((x) => [x.id, x.name])),
      matters: new Map(m.map((x) => [x.id, x.name])),
    };
  }

  async summaries(list: Array<{ doc: DocumentRow; permission: Permission }>): Promise<DocumentSummaryDTO[]> {
    if (!list.length) return [];
    const n = await this.names(list.map((x) => x.doc));
    return list.map(({ doc: d, permission }) => ({
      id: d.id, title: d.title, ownerId: d.ownerId, ownerName: n.users.get(d.ownerId) ?? '',
      projectId: d.projectId, projectName: d.projectId ? n.projects.get(d.projectId) ?? null : null,
      matterId: d.matterId, matterName: d.matterId ? n.matters.get(d.matterId) ?? null : null,
      version: d.version, excerpt: d.contentText.replace(/\s+/g, ' ').trim().slice(0, 240),
      permission: permission as DocumentPermission, createdAt: iso(d.createdAt)!, updatedAt: iso(d.updatedAt)!,
    }));
  }

  async detail(d: DocumentRow, permission: Permission): Promise<DocumentDetailDTO> {
    const [summary] = await this.summaries([{ doc: d, permission }]);
    let shareList: DocumentShareDTO[] = [];
    if (permission === 'owner' || permission === 'admin') {
      const rows = await getDb().select({ userId: shares.userId, permission: shares.permission, name: users.name, email: users.email })
        .from(shares).innerJoin(users, eq(users.id, shares.userId))
        .where(and(eq(shares.resourceType, 'document'), eq(shares.resourceId, d.id)));
      shareList = rows.map((r) => ({ userId: r.userId!, name: r.name, email: r.email, permission: r.permission })); // Phase 8 — P: user rows (inner join)
    }
    return { ...summary!, contentText: d.contentText, shares: shareList };
  }

  async comments(documentId: string): Promise<DocumentCommentDTO[]> {
    const rows = await getDb().select({ c: documentComments, name: users.name }).from(documentComments)
      .leftJoin(users, eq(users.id, documentComments.authorId))
      .where(eq(documentComments.documentId, documentId))
      .orderBy(documentComments.createdAt);
    return rows.map(({ c, name }) => toCommentDTO(c, name ?? commentAuthorFallback(c)));
  }

  async snapshots(documentId: string): Promise<DocumentSnapshotDTO[]> {
    const rows = await getDb().select({
      id: documentSnapshots.id, label: documentSnapshots.label, createdBy: documentSnapshots.createdBy, metadata: documentSnapshots.metadata,
      createdAt: documentSnapshots.createdAt, name: users.name,
    }).from(documentSnapshots).leftJoin(users, eq(users.id, documentSnapshots.createdBy))
      .where(eq(documentSnapshots.documentId, documentId)).orderBy(sql`${documentSnapshots.createdAt} desc`).limit(500);
    // Versions are numbered by order of saving (1 for the first); the document's change counter is not a version number.
    return rows.map((r, i) => toSnapshotDTO(r, r.name, rows.length - i));
  }

  /** 1-based position of a snapshot among the document's snapshots, by time saved. */
  async snapshotNumber(documentId: string, snapshotId: string): Promise<number> {
    const [r] = await getDb().select({ n: sql<number>`count(*)::int` }).from(documentSnapshots)
      .where(and(eq(documentSnapshots.documentId, documentId),
        sql`${documentSnapshots.createdAt} <= (select s.created_at from document_snapshots s where s.id = ${snapshotId})`));
    return Number(r?.n ?? 1) || 1;
  }

  async createSnapshot(auth: AuthContext | null, d: DocumentRow, label: string): Promise<SnapshotRow> {
    const [fresh] = await getDb().select().from(documents).where(eq(documents.id, d.id)).limit(1);
    const doc = ai().loadYDoc(fresh?.ydoc ?? null);
    const snap = ai().takeSnapshot(doc);
    const [row] = await getDb().insert(documentSnapshots).values({
      documentId: d.id, label: label.slice(0, 200), snapshot: snap.snapshot, state: snap.state, createdBy: auth?.user.id ?? null,
      metadata: { version: fresh?.version ?? d.version },
    }).returning();
    return row!;
  }

  /** The JSON content of a stored state (snapshot preview, API content). */
  contentOf(state: Buffer | null): { content: DocNodeJSON; text: string } {
    const doc = ai().loadYDoc(state);
    return { content: ai().yDocToJSON(doc), text: ai().yDocText(doc) };
  }
}

/** Imported Word comments keep their Word author name. */
export function commentAuthorFallback(c: CommentRow): string {
  const a = (c.metadata as Record<string, unknown> | null)?.importedAuthor;
  return typeof a === 'string' && a ? a : 'Former member';
}

export function toCommentDTO(c: CommentRow, authorName: string): DocumentCommentDTO {
  return {
    id: c.id, documentId: c.documentId, threadId: c.threadId, authorId: c.authorId, authorName, body: c.body,
    anchorStart: c.anchorStart ? Buffer.from(c.anchorStart).toString('base64') : null,
    anchorEnd: c.anchorEnd ? Buffer.from(c.anchorEnd).toString('base64') : null,
    quote: c.quote, resolved: c.resolved, createdAt: iso(c.createdAt)!, updatedAt: iso(c.updatedAt)!,
  };
}

export function toSnapshotDTO(r: { id: string; label: string; createdBy: string | null; metadata: Record<string, unknown> | null; createdAt: Date }, name: string | null, number?: number): DocumentSnapshotDTO {
  return {
    id: r.id, label: r.label, createdBy: r.createdBy, createdByName: name, version: number ?? (Number(r.metadata?.version ?? 0) || 0), createdAt: iso(r.createdAt)!,
  };
}
