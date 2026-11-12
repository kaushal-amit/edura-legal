#!/usr/bin/env node
// Fails (exit 1) when a locale file is missing keys that en.json has, has extra keys, or a translated string's
// {placeholder} set (or ICU plural/select branch keywords) differs from English.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'apps', 'web', 'messages');
const flat = (o, p = '', r = {}) => {
  for (const [k, v] of Object.entries(o)) {
    const q = p ? `${p}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) flat(v, q, r);
    else r[q] = v;
  }
  return r;
};
const load = (l) => flat(JSON.parse(fs.readFileSync(path.join(dir, `${l}.json`), 'utf8')));

// Top-level argument names of an ICU message, including those inside plural/select branches.
function placeholders(s) {
  const out = new Set();
  const walk = (str) => {
    let i = 0;
    while (i < str.length) {
      if (str[i] === "'" && (str[i + 1] === '{' || str[i + 1] === '}')) { i += 2; continue; }
      if (str[i] === '{') {
        let depth = 1; let j = i + 1;
        while (j < str.length && depth) { if (str[j] === '{') depth++; else if (str[j] === '}') depth--; j++; }
        const body = str.slice(i + 1, j - 1);
        const m = /^\s*([A-Za-z0-9_]+)\s*(?:,\s*(plural|select|selectordinal|number|date|time)\b)?/.exec(body);
        if (m) {
          out.add(m[1]);
          if (m[2] === 'plural' || m[2] === 'select' || m[2] === 'selectordinal') {
            const rest = body.slice(m[0].length);
            const re = /([A-Za-z0-9_=]+)\s*\{/g; let mm;
            let pos = 0;
            while ((mm = re.exec(rest.slice(pos)))) {
              const start = pos + mm.index + mm[0].length; let d = 1; let k = start;
              while (k < rest.length && d) { if (rest[k] === '{') d++; else if (rest[k] === '}') d--; k++; }
              walk(rest.slice(start, k - 1));
              pos = k; re.lastIndex = 0;
            }
          }
        }
        i = j;
      } else i++;
    }
  };
  walk(s);
  return [...out].sort().join(',');
}
// Plural/select branch selectors (e.g. one, other, =0) must match too: only selectors that sit directly inside a
// plural/select body count (words after the closing brace are plain text).
function branches(s) {
  const out = new Set();
  const scan = (str) => {
    let i = 0;
    while (i < str.length) {
      if (str[i] !== '{') { i++; continue; }
      let d = 1; let j = i + 1;
      while (j < str.length && d) { if (str[j] === '{') d++; else if (str[j] === '}') d--; j++; }
      const body = str.slice(i + 1, j - 1);
      const m = /^\s*[A-Za-z0-9_]+\s*,\s*(plural|select|selectordinal)\s*,/.exec(body);
      if (m) {
        const rest = body.slice(m[0].length);
        let k = 0;
        while (k < rest.length) {
          const mm = /\s*([A-Za-z0-9_=]+)\s*\{/y; mm.lastIndex = k;
          const r = mm.exec(rest);
          if (!r) { k++; continue; }
          out.add(r[1]);
          let dd = 1; let p = k + r[0].length;
          const st = p;
          while (p < rest.length && dd) { if (rest[p] === '{') dd++; else if (rest[p] === '}') dd--; p++; }
          scan(rest.slice(st, p - 1));
          k = p;
        }
      } else scan(body);
      i = j;
    }
  };
  scan(s);
  return [...out].sort().join(',');
}

const en = load('en');
const locales = fs.readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'en.json').map((f) => f.replace(/\.json$/, '')).sort();
let problems = 0;
const report = (loc, kind, items) => {
  if (!items.length) return;
  problems += items.length;
  console.error(`\n[${loc}] ${kind} (${items.length})`);
  for (const i of items.slice(0, 25)) console.error(`  ${i}`);
  if (items.length > 25) console.error(`  ... and ${items.length - 25} more`);
};
for (const loc of locales) {
  const t = load(loc);
  report(loc, 'missing keys', Object.keys(en).filter((k) => !(k in t)));
  report(loc, 'extra keys', Object.keys(t).filter((k) => !(k in en)));
  const bad = [];
  for (const k of Object.keys(en)) {
    if (!(k in t) || typeof en[k] !== 'string' || typeof t[k] !== 'string') continue;
    if (placeholders(en[k]) !== placeholders(t[k])) bad.push(`${k}: {${placeholders(en[k])}} vs {${placeholders(t[k])}}`);
    else if (branches(en[k]) !== branches(t[k])) bad.push(`${k}: plural branches [${branches(en[k])}] vs [${branches(t[k])}]`);
  }
  report(loc, 'placeholder mismatches', bad);
}
const total = Object.keys(en).length;
if (problems) { console.error(`\ni18n check failed: ${problems} problem(s).`); process.exit(1); }
console.log(`i18n check passed: ${locales.length} locales (${locales.join(', ')}) x ${total} keys.`);
