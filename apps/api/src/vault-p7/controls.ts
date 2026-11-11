import { ForbiddenException } from '@nestjs/common';
import { and, clientMatters, clientMatterTags, eq, getDb, projectControls, type files } from '@edura/db';
import type { ClientMatterDTO } from '@edura/shared';
import type { Permission } from '../common/access.service.js';
import type { AuthContext } from '../common/types.js';

// Phase 7 — C: shared helpers (no DI, so existing controllers can call them directly).

export async function getProjectControls(projectId: string): Promise<{ restrictViewers: boolean; retentionDays: number | null }> {
  const [c] = await getDb().select().from(projectControls).where(eq(projectControls.projectId, projectId)).limit(1);
  return { restrictViewers: c?.restrictViewers ?? false, retentionDays: c?.retentionDays ?? null };
}

/** True when the caller only has view access to a project that restricts view-only users. */
export async function isRestrictedViewer(projectId: string | null, permission: Permission): Promise<boolean> {
  if (!projectId || permission !== 'view') return false;
  return (await getProjectControls(projectId)).restrictViewers;
}

/** Throws 403 for a view-only user on a project with "restrict view-only users" on (download / duplicate). */
export async function assertNotRestrictedViewer(
  file: Pick<typeof files.$inferSelect, 'projectId'>, permission: Permission, what = 'download',
): Promise<void> {
  if (await isRestrictedViewer(file.projectId, permission)) {
    throw new ForbiddenException(`View-only users cannot ${what} files in this project`);
  }
}

export const toClientMatterDTO = (c: typeof clientMatters.$inferSelect): ClientMatterDTO => ({
  id: c.id, clientNumber: c.clientNumber, matterNumber: c.matterNumber, clientName: c.clientName, matterName: c.matterName,
  active: c.active, policyText: c.policyText,
});

export async function clientMatterOf(resourceType: 'thread' | 'project' | 'grid', resourceId: string): Promise<ClientMatterDTO | null> {
  const [r] = await getDb().select({ cm: clientMatters }).from(clientMatterTags)
    .innerJoin(clientMatters, eq(clientMatters.id, clientMatterTags.clientMatterId))
    .where(and(eq(clientMatterTags.resourceType, resourceType), eq(clientMatterTags.resourceId, resourceId))).limit(1);
  return r ? toClientMatterDTO(r.cm) : null;
}

/** Quotes a CSV cell; neutralises spreadsheet formulas (=, +, -, @). */
export function csvCell(v: unknown): string {
  if (v == null) return '';
  let s = v instanceof Date ? v.toISOString() : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
export const csvRow = (cells: unknown[]): string => cells.map(csvCell).join(',');

/** Minimal RFC 4180 parser (quoted fields, doubled quotes, CRLF). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  const src = text.replace(/^﻿/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (q) {
      if (ch === '"') { if (src[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}

export const isAuthAdmin = (auth: AuthContext): boolean => auth.role === 'owner' || auth.role === 'admin';
