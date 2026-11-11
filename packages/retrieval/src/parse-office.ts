// Phase 7 F2 / F3: Excel formulas + cell addresses, and Word tracked changes + comments, kept as text at ingest.

function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, '&');
}

// ───────────────────────── Word ─────────────────────────

export interface DocxAnnotated { text: string; insertions: number; deletions: number; comments: number }

/**
 * Walks word/document.xml and keeps tracked changes and comments as annotated text:
 * `[+inserted+]`, `[-deleted-]`, and `[Comment (Author): text]` after the commented passage.
 * Returns null when the file has neither, so plain documents keep the standard extraction.
 */
export async function extractDocxAnnotated(buf: Buffer): Promise<DocxAnnotated | null> {
  const JSZipMod: any = await import('jszip');
  const JSZip = JSZipMod.default ?? JSZipMod;
  const zip = await JSZip.loadAsync(buf);
  const docFile = zip.file('word/document.xml');
  if (!docFile) return null;
  const xml: string = await docFile.async('string');
  const commentFile = zip.file('word/comments.xml');
  const commentsXml: string = commentFile ? await commentFile.async('string') : '';
  const hasChanges = /<w:(ins|del|moveFrom|moveTo)\b[^>]*[^/>]>/.test(xml);
  const hasComments = /<w:commentReference\b/.test(xml) && commentsXml.length > 0;
  if (!hasChanges && !hasComments) return null;

  const attr = (tag: string, name: string): string => decodeEntities(new RegExp(`${name}="([^"]*)"`).exec(tag)?.[1] ?? '');
  const comments = new Map<string, { author: string; text: string }>();
  for (const m of commentsXml.matchAll(/<w:comment\b([^>]*)>([\s\S]*?)<\/w:comment>/g)) {
    const text = [...m[2]!.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].map((t) => decodeEntities(t[1]!)).join('').replace(/\s+/g, ' ').trim();
    comments.set(attr(m[1]!, 'w:id'), { author: attr(m[1]!, 'w:author') || 'Unknown', text });
  }

  let insertions = 0;
  let deletions = 0;
  let used = 0;
  const paragraphs: string[] = [];
  let cur = '';
  let depthIns = 0;
  let depthDel = 0;
  let run: { kind: 'ins' | 'del' | null; text: string } = { kind: null, text: '' };
  const flushRun = () => {
    if (run.text) cur += run.kind === 'ins' ? `[+${run.text}+]` : run.kind === 'del' ? `[-${run.text}-]` : run.text;
    run = { kind: null, text: '' };
  };
  const add = (t: string) => {
    const kind = depthDel > 0 ? 'del' : depthIns > 0 ? 'ins' : null;
    if (run.kind !== kind) flushRun();
    run.kind = kind;
    run.text += t;
  };
  const endParagraph = () => { flushRun(); paragraphs.push(cur); cur = ''; };

  // Tags that matter; <w:t> and <w:delText> are read whole (their text is the next token's content).
  const re = /<(\/?)w:(p|ins|del|moveFrom|moveTo|t|delText|tab|br|cr|tc|commentReference)\b([^>]*?)(\/?)>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    const closing = m[1] === '/';
    const name = m[2]!;
    const selfClosing = m[4] === '/';
    switch (name) {
      case 'p':
        if (closing) endParagraph();
        break;
      case 'ins':
      case 'moveTo':
        if (selfClosing) break; // paragraph-mark revision inside <w:rPr>
        if (closing) depthIns = Math.max(0, depthIns - 1); else { depthIns++; insertions++; }
        break;
      case 'del':
      case 'moveFrom':
        if (selfClosing) break;
        if (closing) depthDel = Math.max(0, depthDel - 1); else { depthDel++; deletions++; }
        break;
      case 't':
      case 'delText': {
        if (closing || selfClosing) break;
        const close = `</w:${name}>`;
        const end = xml.indexOf(close, re.lastIndex);
        if (end > -1) { add(decodeEntities(xml.slice(re.lastIndex, end))); re.lastIndex = end + close.length; }
        break;
      }
      case 'tab': if (!closing) add('\t'); break;
      case 'br':
      case 'cr': if (!closing) add('\n'); break;
      case 'tc': if (closing) add(' | '); break;
      case 'commentReference': {
        const c = comments.get(attr(m[3] ?? '', 'w:id'));
        if (c && !closing) { flushRun(); cur += ` [Comment (${c.author}): ${c.text}]`; used++; }
        break;
      }
    }
  }
  if (cur) endParagraph();
  const text = paragraphs.join('\n').replace(/ \| \n/g, '\n').replace(/ \| $/g, '');
  return { text, insertions, deletions, comments: used };
}

// ───────────────────────── Excel ─────────────────────────

/** Quotes a sheet name for a cell reference when Excel would: `'Q3 Totals'!B2`. */
export function sheetRefName(name: string): string {
  return /^[A-Za-z0-9_.]+$/.test(name) ? name : `'${name.replace(/'/g, "''")}'`;
}

function cellText(v: unknown): string {
  if (v == null) return '';
  const s = v instanceof Date ? v.toISOString().slice(0, 10) : String(v);
  return s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

const MAX_FORMULAS_PER_SHEET = 1500;

/**
 * One sheet as markdown. Every row line starts with its range address (`Sheet1!A2:C2`) and every formula is listed
 * as `Sheet1!C5: =SUM(C2:C4) -> 300`, so a citation quote carries the sheet and cell it came from.
 */
export function sheetToCellMarkdown(utils: any, ws: any, name: string): { md: string; formulas: number } {
  const ref: string | undefined = ws['!ref'];
  if (!ref) return { md: '', formulas: 0 };
  const range = utils.decode_range(ref);
  const sn = sheetRefName(name);
  const rows: unknown[][] = utils.sheet_to_json(ws, { header: 1, raw: false, defval: '', blankrows: true });
  const addr = (r: number, c: number) => utils.encode_cell({ r: range.s.r + r, c: range.s.c + c });
  const data = rows.map((r, i) => ({ r, i })).filter(({ r }) => r.some((c) => cellText(c) !== ''));
  const out: string[] = [];
  if (data.length) {
    const width = Math.max(...data.map(({ r }) => r.length));
    const rowRef = (i: number) => `${sn}!${addr(i, 0)}:${addr(i, width - 1)}`;
    const cells = (r: unknown[]) => Array.from({ length: width }, (_, i) => cellText(r[i])).join(' | ');
    out.push(`Cell addresses are written ${sn}!<column><row>; the first column is ${utils.encode_col(range.s.c)} and the first row ${range.s.r + 1}.`, '');
    out.push(`| ${rowRef(data[0]!.i)} | ${cells(data[0]!.r)} |`, `|${' --- |'.repeat(width + 1)}`);
    for (const { r, i } of data.slice(1)) out.push(`| ${rowRef(i)} | ${cells(r)} |`);
  }
  const formulas: string[] = [];
  let total = 0;
  for (let R = range.s.r; R <= range.e.r; R++) {
    for (let C = range.s.c; C <= range.e.c; C++) {
      const a = utils.encode_cell({ r: R, c: C });
      const cell = ws[a];
      if (!cell || cell.f == null || cell.f === '') continue;
      total++;
      if (formulas.length >= MAX_FORMULAS_PER_SHEET) continue;
      const shown = cell.w ?? (cell.v instanceof Date ? cell.v.toISOString().slice(0, 10) : cell.v);
      const value = shown == null || shown === '' ? 'not calculated' : String(shown);
      formulas.push(`- ${sn}!${a}: =${String(cell.f).replace(/\s+/g, ' ')} -> ${value}`);
    }
  }
  if (formulas.length) {
    out.push('', `Formulas (${total}${total > formulas.length ? `, first ${formulas.length} shown` : ''}):`, ...formulas);
  }
  return { md: out.join('\n'), formulas: total };
}
