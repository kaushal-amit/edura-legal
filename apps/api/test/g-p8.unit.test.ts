/**
 * Phase 8 — G unit tests (no database): grid search ranking, grid cursors, column answer language, suggestion ranking,
 * web domain preferences, DMS result narrowing, Vault organise validation and heuristic plan, template format checks.
 */
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const ai = require('@edura/ai') as typeof import('@edura/ai');
const shared = require('@edura/shared') as typeof import('@edura/shared');

describe('Phase 8 — G (unit)', () => {
  it('grid search terms, scoring, cursors and answer language', () => {
    expect(ai.gridSearchTerms('Which documents have a change of control clause?')).toEqual(['change', 'control', 'clause']);
    const strong = ai.scoreGridCell(['indemnity'], 'indemnity', { value: 'Uncapped indemnity', columnTitle: 'Liability', fileName: 'a.pdf' });
    const title = ai.scoreGridCell(['indemnity'], 'indemnity', { value: 'Yes', columnTitle: 'Indemnity', fileName: 'a.pdf' });
    expect(strong).toBeGreaterThan(title);
    expect(title).toBeGreaterThan(0);
    const id = '0b6f6c1e-2f0a-4a8e-9a55-0c3f4c2b1e11';
    expect(shared.decodeGridCursor(shared.encodeGridCursor(42, id))).toEqual({ ordinal: 42, id });
    expect(shared.decodeGridCursor('garbage')).toBeNull();
    expect(ai.columnLanguageLine({ answerLanguage: 'de' })).toContain('German');
    expect(ai.columnLanguageLine({})).toBeNull();
  });

  it('suggestions: keyword match beats recent use; recent use alone ranks weakly; excluded ids are skipped', () => {
    const now = new Date('2026-11-12T00:00:00Z');
    const cands = [
      { kind: 'project' as const, id: 'p1', title: 'Project Falcon diligence' },
      { kind: 'grid' as const, id: 'g1', title: 'Falcon lease review' },
      { kind: 'workflow' as const, id: 'w1', title: 'Draft a client alert', keywords: 'newsletter update' },
    ];
    const recent = [{ kind: 'workflow' as const, id: 'w1', uses: 5, lastUsedAt: now }];
    const r = ai.rankSuggestions('Summarise the Falcon leases', cands, recent, { now });
    expect(r.map((x) => x.id).slice(0, 2).sort()).toEqual(['g1', 'p1']);
    expect(r.find((x) => x.id === 'w1')?.reason).toBe('recent');
    expect(ai.rankSuggestions('Falcon', cands, [], { exclude: ['p1'] }).some((x) => x.id === 'p1')).toBe(false);
    expect(ai.suggestionTerms('The leases and the leasing')).toEqual(['leas']);
  });

  it('web domain preferences: clean, merge, rank and block', () => {
    expect(shared.cleanDomain('HTTPS://www.Gov.UK/guidance?x=1')).toBe('gov.uk');
    expect(shared.cleanDomain('not a domain')).toBeNull();
    const prefs = ai.mergeDomainPrefs({ preferred: ['a.com', 'b.com'], blocked: ['b.com'] }, { preferredDomains: ['c.org'], blockedDomains: ['d.net'] });
    expect(prefs).toEqual({ preferred: ['c.org', 'a.com'], blocked: ['b.com', 'd.net'] });
    const out = ai.applyDomainPrefs([{ url: 'https://x.d.net/1' }, { url: 'https://z.io' }, { url: 'https://a.com/2' }, { url: 'https://c.org' }], prefs);
    expect(out.map((o) => o.url)).toEqual(['https://c.org', 'https://a.com/2', 'https://z.io']);
  });

  it('DMS narrowing and query planning', () => {
    const r = (name: string, modifiedAt: string | null, location: string | null) => ({ id: name, name, mimeType: '', webUrl: null, modifiedAt, size: 1, location, importable: true, reason: null });
    const list = [r('a.pdf', '2024-03-01T00:00:00Z', 'Clients/Acme'), r('b.docx', '2020-01-01T00:00:00Z', 'Clients/Acme'), r('c.pdf', null, 'Other')];
    expect(ai.narrowDmsResults(list, { modifiedAfter: '2023-01-01' }).map((x) => x.id)).toEqual(['a.pdf', 'c.pdf']);
    expect(ai.narrowDmsResults(list, { folder: 'acme', fileTypes: ['pdf'] }).map((x) => x.id)).toEqual(['a.pdf']);
    expect(ai.mergeDmsResults([[list[0]!], [list[0]!, list[1]!]]).map((x) => x.id)).toEqual(['a.pdf', 'b.docx']);
    expect(ai.parseDmsFilters({ modifiedAfter: 'yesterday', folder: 'x' })).toEqual({ folder: 'x' });
  });

  it('Vault organise: heuristic plan and validation', () => {
    const tree = {
      folders: [{ id: 'd1', parentId: null, name: 'Leases' }],
      files: [
        { id: 'f1', name: 'l1.pdf', folderId: 'd1', docType: 'Lease', summary: null },
        { id: 'f2', name: 'l2.pdf', folderId: null, docType: 'Lease', summary: null },
        { id: 'f3', name: 'nda.pdf', folderId: null, docType: 'NDA', summary: null },
      ],
    };
    const al = ai.buildAliases(tree);
    const plan = ai.heuristicOrganisePlan(tree, al);
    const ops = ai.validateOrganiseOperations(tree, al, plan.operations);
    // l1 is already in Leases; l2 moves there; NDA gets a new folder.
    expect(ops.map((o) => o.op).sort()).toEqual(['create_folder', 'move_file', 'move_file']);
    expect(ops.find((o) => o.op === 'move_file' && o.fileId === 'f2')).toMatchObject({ folderId: 'd1' });
    expect(ops.find((o) => o.op === 'create_folder')).toMatchObject({ name: 'NDA' });
    // A folder name that already exists among siblings is refused; renames keep a clean name.
    const v = ai.validateOrganiseOperations(tree, al, [
      { op: 'create_folder', ref: 'N1', name: 'leases', parent: null },
      { op: 'rename_file', file: 'F3', name: 'NDA / Acme: signed.pdf' },
    ]);
    expect(v).toHaveLength(1);
    expect(v[0]).toMatchObject({ op: 'rename_file', name: 'NDA Acme signed.pdf' });
  });

  it('templates: format and content checks', () => {
    const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0]);
    expect(ai.templateFormatOf('Letter.DOTX', zip)).toBe('docx');
    expect(ai.templateFormatOf('model.xlsx', zip)).toBe('xlsx');
    expect(() => ai.templateFormatOf('a.pdf', zip)).toThrow(/Templates must be/);
    expect(() => ai.templateFormatOf('a.docx', Buffer.from('hello'))).toThrow(/not a valid Office document/);
  });
});
