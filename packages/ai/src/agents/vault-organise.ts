// Phase 8 — G (G6): the "organise this Vault" agent. From a plain-language instruction it proposes folder moves,
// new folders and renames for one Vault project. Nothing changes until the user confirms operations; apply runs only
// the confirmed ones (plus the new folders they need), re-validated against the project at apply time.
import { and, asc, eq, files, folders, getDb, inArray, isNull, vaultOrganisePlans } from '@edura/db';
import type { OrganiseApplyResultDTO, OrganiseOperation, OrganisePlanDTO } from '@edura/shared';
import { audit, loadSettings } from '../context.js';
import { extractJson } from '../json.js';
import { callLLM } from '../llm/index.js';
import { modelFor } from '../routing.js';

export interface VaultTree {
  folders: { id: string; parentId: string | null; name: string }[];
  files: { id: string; name: string; folderId: string | null; docType: string | null; summary: string | null }[];
}

const MAX_FILES_IN_PROMPT = 400;
const MAX_OPERATIONS = 500;
const NAME_MAX = 200;

/** The project's folders and live files; with `folderId`, only that folder's subtree. */
export async function loadVaultTree(projectId: string, folderId?: string | null): Promise<VaultTree> {
  const db = getDb();
  const allFolders = await db.select({ id: folders.id, parentId: folders.parentId, name: folders.name }).from(folders)
    .where(eq(folders.projectId, projectId)).orderBy(asc(folders.name));
  let scope: Set<string> | null = null;
  if (folderId) {
    scope = new Set([folderId]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const f of allFolders) if (f.parentId && scope.has(f.parentId) && !scope.has(f.id)) { scope.add(f.id); grew = true; }
    }
  }
  const fileRows = await db.select({ id: files.id, name: files.name, folderId: files.folderId, docType: files.docType, summary: files.summary }).from(files)
    .where(and(eq(files.projectId, projectId), isNull(files.deletedAt))).orderBy(asc(files.name));
  return {
    folders: scope ? allFolders.filter((f) => scope!.has(f.id)) : allFolders,
    files: scope ? fileRows.filter((f) => f.folderId && scope!.has(f.folderId)) : fileRows,
  };
}

function cleanName(raw: unknown): string | null {
  const s = String(raw ?? '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);
  return s && s !== '.' && s !== '..' ? s : null;
}

const titleCase = (s: string) => s.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/\b\w/g, (c) => c.toUpperCase());

/**
 * Deterministic plan used as the offline (mock) model reply and as a fallback: group the files in scope by document
 * type (or extension) into folders named after the type, creating the folders that do not exist yet.
 */
export function heuristicOrganisePlan(tree: VaultTree, aliases: Aliases): { summary: string; operations: Record<string, unknown>[] } {
  const groups = new Map<string, VaultTree['files']>();
  for (const f of tree.files) {
    const ext = f.name.includes('.') ? f.name.split('.').pop()!.toLowerCase() : 'other';
    const key = titleCase(f.docType?.trim() || (ext === 'eml' || ext === 'msg' ? 'Correspondence' : `${ext.toUpperCase()} files`));
    groups.set(key, [...(groups.get(key) ?? []), f]);
  }
  const ops: Record<string, unknown>[] = [];
  let n = 0;
  for (const [name, list] of groups) {
    // An existing folder with the same name (ignoring case and a plural "s") is reused.
    const norm = (s: string) => s.trim().toLowerCase().replace(/s$/, '');
    const existing = tree.folders.find((d) => norm(d.name) === norm(name));
    let target: string;
    if (existing) target = aliases.folderAlias.get(existing.id)!;
    else {
      target = `N${++n}`;
      ops.push({ op: 'create_folder', ref: target, name, parent: null, reason: `Holds the ${list.length} ${name.toLowerCase()} document(s)` });
    }
    for (const f of list) {
      if (existing && f.folderId === existing.id) continue;
      ops.push({ op: 'move_file', file: aliases.fileAlias.get(f.id), to: target, reason: `Document type: ${name}` });
    }
  }
  return { summary: ops.length ? `Group ${tree.files.length} documents into ${groups.size} folders by document type.` : 'The project is already organised by document type.', operations: ops };
}

export interface Aliases { fileAlias: Map<string, string>; folderAlias: Map<string, string>; byAlias: Map<string, { kind: 'file' | 'folder'; id: string }> }

export function buildAliases(tree: VaultTree): Aliases {
  const fileAlias = new Map<string, string>(); const folderAlias = new Map<string, string>(); const byAlias = new Map<string, { kind: 'file' | 'folder'; id: string }>();
  tree.folders.forEach((d, i) => { folderAlias.set(d.id, `D${i + 1}`); byAlias.set(`D${i + 1}`, { kind: 'folder', id: d.id }); });
  tree.files.forEach((f, i) => { fileAlias.set(f.id, `F${i + 1}`); byAlias.set(`F${i + 1}`, { kind: 'file', id: f.id }); });
  return { fileAlias, folderAlias, byAlias };
}

/**
 * Turns the model's alias-based operations into checked operations with ids: unknown files / folders, no-op moves,
 * duplicate names in a folder, folder cycles and operations on the same item twice are dropped.
 */
export function validateOrganiseOperations(tree: VaultTree, aliases: Aliases, raw: unknown[]): (OrganiseOperation & { reason?: string })[] {
  const out: (OrganiseOperation & { reason?: string })[] = [];
  const folderById = new Map(tree.folders.map((d) => [d.id, d]));
  const fileById = new Map(tree.files.map((f) => [f.id, f]));
  const created = new Map<string, { name: string; parentId: string | null; parentRef: string | null }>();
  const touchedFiles = new Set<string>(); const touchedFolders = new Set<string>();
  const parentOf = new Map<string, string | null>(tree.folders.map((d) => [d.id, d.parentId]));
  let n = 0;
  const nextId = () => `op${++n}`;
  const reasonOf = (o: Record<string, unknown>) => (typeof o.reason === 'string' && o.reason.trim() ? o.reason.trim().slice(0, 300) : undefined);
  /** A target: existing folder alias → id, new-folder ref → ref, null / 'root' → project root. */
  const target = (v: unknown): { folderId: string | null; ref: string | null } | undefined => {
    if (v === null || v === undefined || v === '' || v === 'root') return { folderId: null, ref: null };
    const s = String(v);
    if (created.has(s)) return { folderId: null, ref: s };
    const a = aliases.byAlias.get(s);
    return a?.kind === 'folder' ? { folderId: a.id, ref: null } : undefined;
  };
  const siblingsHave = (parentId: string | null, parentRef: string | null, name: string, exceptFolder?: string) =>
    (!parentRef && tree.folders.some((d) => d.parentId === parentId && d.id !== exceptFolder && d.name.toLowerCase() === name.toLowerCase()))
    || [...created.values()].some((c) => c.parentId === parentId && c.parentRef === parentRef && c.name.toLowerCase() === name.toLowerCase());

  for (const item of raw.slice(0, MAX_OPERATIONS)) {
    const o = (item ?? {}) as Record<string, unknown>;
    const reason = reasonOf(o);
    switch (o.op) {
      case 'create_folder': {
        const ref = typeof o.ref === 'string' && /^N\d{1,4}$/.test(o.ref) ? o.ref : null;
        const name = cleanName(o.name);
        const parent = target(o.parent);
        if (!ref || !name || !parent || created.has(ref)) break;
        if (siblingsHave(parent.folderId, parent.ref, name)) break;
        created.set(ref, { name, parentId: parent.folderId, parentRef: parent.ref });
        out.push({ id: nextId(), op: 'create_folder', ref, name, parentId: parent.folderId, ...(parent.ref ? { parentRef: parent.ref } : {}), ...(reason ? { reason } : {}) });
        break;
      }
      case 'move_file': {
        const a = aliases.byAlias.get(String(o.file ?? ''));
        const to = target(o.to);
        if (a?.kind !== 'file' || !to || touchedFiles.has(a.id)) break;
        const f = fileById.get(a.id)!;
        if (!to.ref && to.folderId === f.folderId) break; // no-op
        touchedFiles.add(a.id);
        out.push({ id: nextId(), op: 'move_file', fileId: f.id, fileName: f.name, folderId: to.folderId, ...(to.ref ? { folderRef: to.ref } : {}), fromFolderId: f.folderId, ...(reason ? { reason } : {}) });
        break;
      }
      case 'rename_file': {
        const a = aliases.byAlias.get(String(o.file ?? ''));
        const name = cleanName(o.name);
        if (a?.kind !== 'file' || !name) break;
        const f = fileById.get(a.id)!;
        if (name === f.name || out.some((x) => x.op === 'rename_file' && x.fileId === f.id)) break;
        out.push({ id: nextId(), op: 'rename_file', fileId: f.id, fileName: f.name, name, ...(reason ? { reason } : {}) });
        break;
      }
      case 'rename_folder': {
        const a = aliases.byAlias.get(String(o.folder ?? ''));
        const name = cleanName(o.name);
        if (a?.kind !== 'folder' || !name || out.some((x) => x.op === 'rename_folder' && x.folderId === a.id)) break;
        const d = folderById.get(a.id)!;
        if (name === d.name || siblingsHave(d.parentId, null, name, d.id)) break;
        out.push({ id: nextId(), op: 'rename_folder', folderId: d.id, folderName: d.name, name, ...(reason ? { reason } : {}) });
        break;
      }
      case 'move_folder': {
        const a = aliases.byAlias.get(String(o.folder ?? ''));
        const to = target(o.to);
        if (a?.kind !== 'folder' || !to || touchedFolders.has(a.id)) break;
        const d = folderById.get(a.id)!;
        if (!to.ref && to.folderId === d.parentId) break;
        // Cycle: the target is the folder itself or one of its descendants (new folders under it count too).
        let cur: string | null = to.folderId ?? (to.ref ? created.get(to.ref)!.parentId : null);
        let cyc = to.folderId === d.id;
        const seen = new Set<string>();
        while (cur && !cyc && !seen.has(cur)) { seen.add(cur); if (cur === d.id) cyc = true; cur = parentOf.get(cur) ?? null; }
        if (cyc) break;
        touchedFolders.add(a.id);
        out.push({ id: nextId(), op: 'move_folder', folderId: d.id, folderName: d.name, parentId: to.folderId, ...(to.ref ? { parentRef: to.ref } : {}), ...(reason ? { reason } : {}) });
        break;
      }
      default: break;
    }
  }
  // Drop new folders nothing uses (they would be empty).
  const used = new Set<string>();
  for (const op of out) {
    if (op.op === 'move_file' && op.folderRef) used.add(op.folderRef);
    if ((op.op === 'move_folder' || op.op === 'create_folder') && op.parentRef) used.add(op.parentRef);
  }
  let changed = true;
  let kept = out;
  while (changed) {
    changed = false;
    const next = kept.filter((op) => op.op !== 'create_folder' || used.has(op.ref));
    if (next.length !== kept.length) { changed = true; kept = next; used.clear(); for (const op of kept) { if (op.op === 'move_file' && op.folderRef) used.add(op.folderRef); if ((op.op === 'move_folder' || op.op === 'create_folder') && op.parentRef) used.add(op.parentRef); } }
  }
  return kept;
}

const ORGANISE_SYSTEM = `You organise a legal document repository (a Vault project). Given the folder tree, the documents and an instruction, propose concrete operations. Use only these JSON operations:
{"op":"create_folder","ref":"N1","name":"…","parent":"D2"|"N1"|null,"reason":"…"}
{"op":"move_file","file":"F3","to":"D2"|"N1"|null,"reason":"…"}
{"op":"rename_file","file":"F3","name":"…","reason":"…"}
{"op":"rename_folder","folder":"D1","name":"…","reason":"…"}
{"op":"move_folder","folder":"D1","to":"D2"|"N1"|null,"reason":"…"}
F and D are the aliases given; N refs are folders you create (define them before use); null = the project root.
Keep file extensions when renaming. Do not delete anything. Propose only what the instruction asks for.
Reply with JSON only: {"summary":"one sentence","operations":[…]}`;

function treePrompt(tree: VaultTree, aliases: Aliases): string {
  const path = new Map<string, string>();
  const byId = new Map(tree.folders.map((d) => [d.id, d]));
  const pathOf = (id: string, depth = 0): string => {
    if (path.has(id)) return path.get(id)!;
    const d = byId.get(id);
    if (!d || depth > 20) return '';
    const p = (d.parentId && byId.has(d.parentId) ? pathOf(d.parentId, depth + 1) + '/' : '/') + d.name;
    path.set(id, p);
    return p;
  };
  const folderLines = tree.folders.map((d) => `${aliases.folderAlias.get(d.id)}: ${pathOf(d.id)}`);
  const fileLines = tree.files.slice(0, MAX_FILES_IN_PROMPT).map((f) =>
    `${aliases.fileAlias.get(f.id)}: ${f.name} — in ${f.folderId ? aliases.folderAlias.get(f.folderId) ?? '(other folder)' : 'root'}${f.docType ? ` — ${f.docType}` : ''}${f.summary ? ` — ${f.summary.slice(0, 140)}` : ''}`);
  return `Folders:\n${folderLines.join('\n') || '(none)'}\n\nDocuments (${tree.files.length}${tree.files.length > MAX_FILES_IN_PROMPT ? `, first ${MAX_FILES_IN_PROMPT} shown` : ''}):\n${fileLines.join('\n') || '(none)'}`;
}

type PlanRow = typeof vaultOrganisePlans.$inferSelect;
export function toOrganisePlanDTO(r: PlanRow): OrganisePlanDTO {
  return {
    id: r.id, projectId: r.projectId, instruction: r.instruction, summary: r.summary,
    operations: r.operations as OrganisePlanDTO['operations'], status: r.status,
    result: (r.result as OrganiseApplyResultDTO | null) ?? null, createdAt: r.createdAt.toISOString(),
  };
}

/** Plans the reorganisation (model call; the mock answers with the heuristic plan) and stores it as 'proposed'. */
export async function proposeOrganisePlan(a: { workspaceId: string; userId: string; projectId: string; instruction: string; folderId?: string | null }): Promise<OrganisePlanDTO> {
  const tree = await loadVaultTree(a.projectId, a.folderId);
  const aliases = buildAliases(tree);
  const fallback = heuristicOrganisePlan(tree, aliases);
  let parsed: { summary?: unknown; operations?: unknown } | null = null;
  if (tree.files.length || tree.folders.length) {
    const settings = await loadSettings(a.workspaceId).catch(() => null);
    const res = await callLLM({
      task: 'agent_analyze', tier: 'standard', model: modelFor('standard', settings?.allowedModelTiers), system: ORGANISE_SYSTEM,
      messages: [{ role: 'user', content: `${treePrompt(tree, aliases)}\n\nInstruction: ${a.instruction}` }],
      maxTokens: 6000, mock: { reply: fallback },
    }, { workspaceId: a.workspaceId, userId: a.userId, feature: 'agent' });
    parsed = extractJson<{ summary?: unknown; operations?: unknown }>(res.text);
  }
  const rawOps = Array.isArray(parsed?.operations) ? parsed!.operations as unknown[] : [];
  const operations = validateOrganiseOperations(tree, aliases, rawOps);
  const summary = typeof parsed?.summary === 'string' && parsed.summary.trim() ? parsed.summary.trim().slice(0, 500)
    : operations.length ? `${operations.length} proposed change(s).` : 'No changes proposed.';
  const [row] = await getDb().insert(vaultOrganisePlans).values({
    workspaceId: a.workspaceId, projectId: a.projectId, userId: a.userId, instruction: a.instruction, operations, summary,
    metadata: { folderId: a.folderId ?? null, files: tree.files.length, folders: tree.folders.length },
  }).returning();
  await audit({ workspaceId: a.workspaceId, userId: a.userId, action: 'vault.organise_plan', resourceType: 'project', resourceId: a.projectId, metadata: { planId: row!.id, operations: operations.length } });
  return toOrganisePlanDTO(row!);
}

/**
 * Applies the confirmed operations of a proposed plan in one transaction. New folders that a confirmed operation needs
 * are created even when not ticked. Each operation is re-checked against the current project state; stale ones are
 * skipped with a reason. The caller has checked edit access to the project.
 */
export async function applyOrganisePlan(a: { workspaceId: string; userId: string; planId: string; operationIds: string[] }): Promise<OrganisePlanDTO> {
  const db = getDb();
  const [plan] = await db.select().from(vaultOrganisePlans).where(and(eq(vaultOrganisePlans.id, a.planId), eq(vaultOrganisePlans.workspaceId, a.workspaceId))).limit(1);
  if (!plan) throw Object.assign(new Error('Plan not found'), { statusCode: 404 });
  if (plan.status !== 'proposed') throw Object.assign(new Error(`This plan was already ${plan.status}`), { statusCode: 409 });
  const ops = plan.operations as (OrganiseOperation & { reason?: string })[];
  const chosen = new Set(a.operationIds.filter((id) => ops.some((o) => o.id === id)));
  if (!chosen.size) throw Object.assign(new Error('None of the chosen operations are in this plan'), { statusCode: 400 });
  // Include the create_folder operations the chosen ones depend on (transitively).
  const createByRef = new Map(ops.filter((o): o is Extract<OrganiseOperation, { op: 'create_folder' }> => o.op === 'create_folder').map((o) => [o.ref, o]));
  const need = (ref: string | null | undefined) => {
    let r = ref;
    while (r && createByRef.has(r)) { const c = createByRef.get(r)!; if (chosen.has(c.id)) break; chosen.add(c.id); r = c.parentRef ?? null; }
  };
  for (const o of ops) if (chosen.has(o.id)) {
    if (o.op === 'move_file') need(o.folderRef);
    if (o.op === 'move_folder' || o.op === 'create_folder') need(o.parentRef);
  }
  const result: OrganiseApplyResultDTO = { applied: [], skipped: [], createdFolders: [] };
  const projectId = plan.projectId;
  await db.transaction(async (tx) => {
    const liveFolders = await tx.select({ id: folders.id, parentId: folders.parentId, name: folders.name }).from(folders).where(eq(folders.projectId, projectId));
    const folderSet = new Map(liveFolders.map((f) => [f.id, f]));
    const fileIds = ops.flatMap((o) => (o.op === 'move_file' || o.op === 'rename_file' ? [o.fileId] : []));
    const liveFiles = fileIds.length
      ? await tx.select({ id: files.id, folderId: files.folderId }).from(files).where(and(eq(files.projectId, projectId), inArray(files.id, fileIds), isNull(files.deletedAt)))
      : [];
    const fileSet = new Map(liveFiles.map((f) => [f.id, f]));
    const refIds = new Map<string, string>();
    const resolve = (folderId: string | null, ref?: string | null): string | null | undefined => {
      if (ref) return refIds.get(ref); // undefined when the new folder could not be created
      if (folderId === null) return null;
      return folderSet.has(folderId) ? folderId : undefined;
    };
    for (const o of ops) {
      if (!chosen.has(o.id)) continue;
      const skip = (reason: string) => result.skipped.push({ id: o.id, reason });
      switch (o.op) {
        case 'create_folder': {
          const parent = resolve(o.parentId, o.parentRef);
          if (parent === undefined) { skip('Its parent folder no longer exists'); break; }
          const clash = [...folderSet.values()].find((f) => f.parentId === parent && f.name.toLowerCase() === o.name.toLowerCase());
          if (clash) { refIds.set(o.ref, clash.id); result.applied.push(o.id); break; } // reuse an equal folder made meanwhile
          const [row] = await tx.insert(folders).values({ projectId, parentId: parent, name: o.name }).returning({ id: folders.id });
          refIds.set(o.ref, row!.id);
          folderSet.set(row!.id, { id: row!.id, parentId: parent, name: o.name });
          result.createdFolders.push({ ref: o.ref, id: row!.id, name: o.name });
          result.applied.push(o.id);
          break;
        }
        case 'move_file': {
          if (!fileSet.has(o.fileId)) { skip('The file is no longer in this project'); break; }
          const to = resolve(o.folderId, o.folderRef);
          if (to === undefined) { skip('The target folder no longer exists'); break; }
          await tx.update(files).set({ folderId: to }).where(eq(files.id, o.fileId));
          result.applied.push(o.id);
          break;
        }
        case 'rename_file': {
          if (!fileSet.has(o.fileId)) { skip('The file is no longer in this project'); break; }
          await tx.update(files).set({ name: o.name }).where(eq(files.id, o.fileId));
          result.applied.push(o.id);
          break;
        }
        case 'rename_folder': {
          if (!folderSet.has(o.folderId)) { skip('The folder no longer exists'); break; }
          await tx.update(folders).set({ name: o.name }).where(eq(folders.id, o.folderId));
          folderSet.get(o.folderId)!.name = o.name;
          result.applied.push(o.id);
          break;
        }
        case 'move_folder': {
          if (!folderSet.has(o.folderId)) { skip('The folder no longer exists'); break; }
          const to = resolve(o.parentId, o.parentRef);
          if (to === undefined) { skip('The target folder no longer exists'); break; }
          let cur: string | null = to; let cyc = false; const seen = new Set<string>();
          while (cur && !seen.has(cur)) { seen.add(cur); if (cur === o.folderId) { cyc = true; break; } cur = folderSet.get(cur)?.parentId ?? null; }
          if (cyc) { skip('The move would put the folder inside itself'); break; }
          await tx.update(folders).set({ parentId: to }).where(eq(folders.id, o.folderId));
          folderSet.get(o.folderId)!.parentId = to;
          result.applied.push(o.id);
          break;
        }
      }
    }
    await tx.update(vaultOrganisePlans).set({ status: 'applied', result: result as unknown as Record<string, unknown>, updatedAt: new Date() }).where(eq(vaultOrganisePlans.id, plan.id));
  });
  await audit({
    workspaceId: a.workspaceId, userId: a.userId, action: 'vault.organise_apply', resourceType: 'project', resourceId: projectId,
    metadata: { planId: plan.id, applied: result.applied.length, skipped: result.skipped.length, createdFolders: result.createdFolders.length, declined: ops.length - chosen.size },
  });
  const [after] = await db.select().from(vaultOrganisePlans).where(eq(vaultOrganisePlans.id, plan.id)).limit(1);
  return toOrganisePlanDTO(after!);
}
