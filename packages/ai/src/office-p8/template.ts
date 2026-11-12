// Phase 8 — F: apply an uploaded Word template to a generated .docx. The template contributes its styles (fonts,
// heading looks, colours, spacing), theme, fonts table, numbering definitions, headers and footers (with their
// images) and page setup (size, margins, columns). The generated body, footnotes and list numbering are kept.
import JSZip from 'jszip';

const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = {
  header: 'application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml',
  footer: 'application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml',
  theme: 'application/vnd.openxmlformats-officedocument.theme+xml',
  numbering: 'application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml',
  fontTable: 'application/vnd.openxmlformats-officedocument.wordprocessingml.fontTable+xml',
};
const MEDIA_CT: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', tif: 'image/tiff', tiff: 'image/tiff',
  emf: 'image/x-emf', wmf: 'image/x-wmf', svg: 'image/svg+xml',
};
const NUM_OFFSET = 1000;

interface Rel { id: string; type: string; target: string; mode: string | null; raw: string }

function parseRels(xml: string | undefined): Rel[] {
  if (!xml) return [];
  return [...xml.matchAll(/<Relationship\b[^>]*\/?>/g)].map((m) => ({
    id: /\bId="([^"]+)"/.exec(m[0])?.[1] ?? '', type: /\bType="([^"]+)"/.exec(m[0])?.[1] ?? '',
    target: /\bTarget="([^"]+)"/.exec(m[0])?.[1] ?? '', mode: /\bTargetMode="([^"]+)"/.exec(m[0])?.[1] ?? null, raw: m[0],
  }));
}

const relXml = (r: { id: string; type: string; target: string; mode?: string | null }) =>
  `<Relationship Id="${r.id}" Type="${r.type}" Target="${r.target}"${r.mode ? ` TargetMode="${r.mode}"` : ''}/>`;

function addRels(xml: string | undefined, rels: { id: string; type: string; target: string; mode?: string | null }[]): string {
  const base = xml ?? `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>`;
  return base.replace(/<\/Relationships>\s*$/, `${rels.map(relXml).join('')}</Relationships>`);
}

function addOverride(ct: string, part: string, type: string): string {
  if (ct.includes(`PartName="${part}"`)) return ct;
  return ct.replace(/<\/Types>\s*$/, `<Override PartName="${part}" ContentType="${type}"/></Types>`);
}
function addDefault(ct: string, ext: string, type: string): string {
  if (new RegExp(`<Default\\b[^>]*Extension="${ext}"`, 'i').test(ct)) return ct;
  return ct.replace(/<\/Types>\s*$/, `<Default Extension="${ext}" ContentType="${type}"/></Types>`);
}

/** The body-level section properties (the last <w:sectPr> directly in <w:body>). */
function bodySectPr(doc: string): { xml: string; start: number; end: number } | null {
  const bodyEnd = doc.lastIndexOf('</w:body>');
  if (bodyEnd < 0) return null;
  const start = doc.lastIndexOf('<w:sectPr', bodyEnd);
  if (start < 0) return null;
  // A sectPr inside a paragraph's pPr ends an inner section, not the body: the body's comes after the last block.
  if (Math.max(doc.lastIndexOf('</w:p>', bodyEnd), doc.lastIndexOf('</w:tbl>', bodyEnd), doc.lastIndexOf('</w:sdt>', bodyEnd)) > start) return null;
  const selfClose = /^<w:sectPr\b[^>]*\/>/.exec(doc.slice(start));
  const end = selfClose ? start + selfClose[0].length : doc.indexOf('</w:sectPr>', start) + '</w:sectPr>'.length;
  return { xml: doc.slice(start, end), start, end };
}

const styleBlocks = (styles: string) => [...styles.matchAll(/<w:style\b[^>]*?(?:\/>|>[\s\S]*?<\/w:style>)/g)].map((m) => ({ xml: m[0], id: /w:styleId="([^"]+)"/.exec(m[0])?.[1] ?? '' }));

const shiftNumIds = (xml: string) => xml.replace(/(<w:numId\s+w:val=")(\d+)(")/g, (_m, a: string, n: string, b: string) => `${a}${Number(n) === 0 ? 0 : Number(n) + NUM_OFFSET}${b}`);

/** Describe what a template would contribute (for the template list). */
export async function inspectDocxTemplate(buffer: Buffer): Promise<{ styles: boolean; headers: number; footers: number; margins: boolean }> {
  const zip = await JSZip.loadAsync(buffer);
  const doc = await zip.file('word/document.xml')?.async('string');
  if (!doc) throw new Error('This file is not a Word document or template (word/document.xml is missing).');
  const sect = bodySectPr(doc)?.xml ?? '';
  return {
    styles: !!zip.file('word/styles.xml'),
    headers: (sect.match(/<w:headerReference\b/g) ?? []).length,
    footers: (sect.match(/<w:footerReference\b/g) ?? []).length,
    margins: /<w:pgMar\b/.test(sect),
  };
}

export async function applyDocxTemplate(generated: Buffer, template: Buffer): Promise<Buffer> {
  const out = await JSZip.loadAsync(generated);
  const tpl = await JSZip.loadAsync(template);
  const tplDoc = await tpl.file('word/document.xml')?.async('string');
  if (!tplDoc) throw new Error('The template is not a Word document');
  let ct = await out.file('[Content_Types].xml')!.async('string');
  const docRelsPath = 'word/_rels/document.xml.rels';
  let docRels = await out.file(docRelsPath)?.async('string');
  const outRels = parseRels(docRels);
  const tplRels = parseRels(await tpl.file(docRelsPath)?.async('string'));
  const newRels: { id: string; type: string; target: string; mode?: string | null }[] = [];
  let relN = 0;
  const nextRelId = () => { let id: string; do id = `rIdTpl${++relN}`; while (outRels.some((r) => r.id === id)); return id; };
  const hasRelType = (suffix: string) => outRels.some((r) => r.type.endsWith(suffix)) || newRels.some((r) => r.type.endsWith(suffix));

  // 1. Numbering: template definitions are appended with shifted ids so the template's styles keep their numbering.
  const tplNumbering = await tpl.file('word/numbering.xml')?.async('string');
  if (tplNumbering) {
    const abstracts = [...tplNumbering.matchAll(/<w:abstractNum\b[\s\S]*?<\/w:abstractNum>/g)].map((m) =>
      m[0].replace(/w:abstractNumId="(\d+)"/, (_x, n: string) => `w:abstractNumId="${Number(n) + NUM_OFFSET}"`).replace(/<w:nsid\b[^>]*\/>/, ''));
    const nums = [...tplNumbering.matchAll(/<w:num\b[^>]*w:numId="(\d+)"[^>]*>[\s\S]*?<\/w:num>/g)].map((m) =>
      m[0].replace(/w:numId="(\d+)"/, (_x, n: string) => `w:numId="${Number(n) + NUM_OFFSET}"`)
        .replace(/(<w:abstractNumId\s+w:val=")(\d+)(")/, (_x, a: string, n: string, b: string) => `${a}${Number(n) + NUM_OFFSET}${b}`));
    let numbering = await out.file('word/numbering.xml')?.async('string');
    if (!numbering) {
      numbering = tplNumbering.replace(/<w:numbering\b([^>]*)>[\s\S]*<\/w:numbering>/, '<w:numbering$1></w:numbering>');
      out.file('word/numbering.xml', numbering);
      ct = addOverride(ct, '/word/numbering.xml', CT.numbering);
      if (!hasRelType('/numbering')) newRels.push({ id: nextRelId(), type: `${REL_NS}/numbering`, target: 'numbering.xml' });
    }
    // abstractNum elements must precede num elements.
    const firstNum = numbering.search(/<w:num\b/);
    numbering = firstNum >= 0
      ? numbering.slice(0, firstNum) + abstracts.join('') + numbering.slice(firstNum)
      : numbering.replace(/<\/w:numbering>/, `${abstracts.join('')}</w:numbering>`);
    numbering = numbering.replace(/<\/w:numbering>/, `${nums.join('')}</w:numbering>`);
    out.file('word/numbering.xml', numbering);
  }

  // 2. Styles: the template's, plus any style the generated document uses that the template lacks.
  const tplStyles = await tpl.file('word/styles.xml')?.async('string');
  const genStyles = await out.file('word/styles.xml')?.async('string');
  if (tplStyles) {
    let merged = tplNumbering ? shiftNumIds(tplStyles) : tplStyles.replace(/<w:numPr>[\s\S]*?<\/w:numPr>/g, '');
    if (genStyles) {
      const have = new Set(styleBlocks(merged).map((s) => s.id));
      const missing = styleBlocks(genStyles).filter((s) => s.id && !have.has(s.id)).map((s) => s.xml);
      merged = merged.replace(/<\/w:styles>\s*$/, `${missing.join('')}</w:styles>`);
    }
    out.file('word/styles.xml', merged);
  }

  // 3. Theme and fonts table.
  for (const [suffix, type] of [['/theme', CT.theme], ['/fontTable', CT.fontTable]] as const) {
    const rel = tplRels.find((r) => r.type.endsWith(suffix));
    if (!rel) continue;
    const src = `word/${rel.target.replace(/^\.?\//, '')}`;
    const data = await tpl.file(src)?.async('uint8array');
    if (!data) continue;
    const existing = outRels.find((r) => r.type.endsWith(suffix));
    const target = existing?.target ?? rel.target;
    out.file(`word/${target.replace(/^\.?\//, '')}`, data);
    ct = addOverride(ct, `/word/${target.replace(/^\.?\//, '')}`, type);
    if (!existing) newRels.push({ id: nextRelId(), type: rel.type, target });
  }

  // 4. Headers / footers referenced by the template's body section, with their own relationships (images).
  const tplSect = bodySectPr(tplDoc);
  let sect = tplSect?.xml ?? null;
  if (sect) {
    let partN = 0;
    for (const ref of [...sect.matchAll(/<w:(header|footer)Reference\b[^>]*r:id="([^"]+)"[^>]*\/>/g)]) {
      const kind = ref[1] as 'header' | 'footer';
      const rel = tplRels.find((r) => r.id === ref[2]);
      if (!rel) continue;
      const srcPath = `word/${rel.target.replace(/^\.?\//, '')}`;
      let xml = await tpl.file(srcPath)?.async('string');
      if (!xml) continue;
      const name = `${kind}_tpl${++partN}.xml`;
      // The part's own relationships: copy images under new names.
      const srcRelsPath = srcPath.replace(/word\/([^/]+)$/, 'word/_rels/$1.rels');
      const partRels = parseRels(await tpl.file(srcRelsPath)?.async('string'));
      const keep: { id: string; type: string; target: string; mode?: string | null }[] = [];
      for (const pr of partRels) {
        if (pr.mode === 'External') { keep.push(pr); continue; }
        const mediaSrc = `word/${pr.target.replace(/^\.?\//, '')}`;
        const data = await tpl.file(mediaSrc)?.async('uint8array');
        if (!data) continue;
        const ext = (/\.([a-z0-9]+)$/i.exec(mediaSrc)?.[1] ?? 'bin').toLowerCase();
        const target = `media/tpl${partN}_${pr.id}.${ext}`;
        out.file(`word/${target}`, data);
        if (MEDIA_CT[ext]) ct = addDefault(ct, ext, MEDIA_CT[ext]!);
        keep.push({ id: pr.id, type: pr.type, target, mode: null });
      }
      if (tplNumbering) xml = shiftNumIds(xml);
      out.file(`word/${name}`, xml);
      if (keep.length) out.file(`word/_rels/${name}.rels`, addRels(undefined, keep));
      ct = addOverride(ct, `/word/${name}`, CT[kind]);
      const id = nextRelId();
      newRels.push({ id, type: `${REL_NS}/${kind}`, target: name });
      sect = sect.replace(ref[0], ref[0].replace(/r:id="[^"]+"/, `r:id="${id}"`));
    }
  }

  // 5. Page setup: the template's body section replaces the generated one (the generated header / footer, e.g. page numbers, is dropped when the template has its own).
  let doc = await out.file('word/document.xml')!.async('string');
  const genSect = bodySectPr(doc);
  if (sect) {
    const tplHasHF = /<w:(header|footer)Reference\b/.test(sect);
    if (!tplHasHF && genSect) {
      // Keep the generated header / footer references (page numbers) inside the template's page setup.
      const refs = genSect.xml.match(/<w:(header|footer)Reference\b[^>]*\/>/g) ?? [];
      sect = sect.replace(/^(<w:sectPr\b[^>]*>)/, `$1${refs.join('')}`);
    }
    if (!/xmlns:r=/.test(doc) && /r:id=/.test(sect)) doc = doc.replace(/<w:document\b/, `<w:document xmlns:r="${REL_NS}"`);
    doc = genSect ? doc.slice(0, genSect.start) + sect + doc.slice(genSect.end) : doc.replace(/<\/w:body>/, `${sect}</w:body>`);
    out.file('word/document.xml', doc);
  }

  if (newRels.length) { docRels = addRels(docRels, newRels); out.file(docRelsPath, docRels); }
  out.file('[Content_Types].xml', ct);
  return out.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
