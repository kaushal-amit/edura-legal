import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { detectLanguage, ftsConfigFor, answerLanguageLine, resolveLocale } from '@edura/shared';
import {
  activeEmbeddingTarget, effectiveEmbeddingModel, targetForModel, LOCAL_EMBEDDING_MODEL, LOCAL_MULTILINGUAL_EMBEDDING_MODEL,
} from '../src/embed.js';

describe('language detection', () => {
  it('detects English, German, French and Spanish legal text', () => {
    expect(detectLanguage('The Supplier shall deliver the goods and the Buyer shall pay within thirty days of the invoice.')).toBe('en');
    expect(detectLanguage('Der Lieferant ist verpflichtet, die Ware innerhalb von dreißig Tagen zu liefern, und der Käufer zahlt nicht sofort.')).toBe('de');
    expect(detectLanguage('Le fournisseur doit livrer les marchandises dans les délais et le client paie la facture selon les termes du contrat.')).toBe('fr');
    expect(detectLanguage('El proveedor debe entregar los bienes y el comprador paga la factura según los términos del contrato firmado.')).toBe('es');
  });

  it('returns null for short, empty or ambiguous text', () => {
    expect(detectLanguage('')).toBeNull();
    expect(detectLanguage('Indemnity cap')).toBeNull();
    expect(detectLanguage('1234 5678 9012')).toBeNull();
  });
});

describe('full-text config choice', () => {
  it('maps the four languages and falls back to simple', () => {
    expect(ftsConfigFor('en')).toBe('english');
    expect(ftsConfigFor('de')).toBe('german');
    expect(ftsConfigFor('fr')).toBe('french');
    expect(ftsConfigFor('es')).toBe('spanish');
    expect(ftsConfigFor('it')).toBe('simple');
    expect(ftsConfigFor(null)).toBe('simple');
    expect(ftsConfigFor(undefined)).toBe('simple');
  });
});

describe('answer language and locale resolution', () => {
  it('builds the system-prompt line', () => {
    expect(answerLanguageLine('de')).toBe('Answer in German. Quote sources verbatim in their original language.');
  });
  it('prefers profile, then cookie, then workspace default, then en', () => {
    expect(resolveLocale({ userLocale: 'fr', cookie: 'de', workspaceDefault: 'es' })).toBe('fr');
    expect(resolveLocale({ userLocale: null, cookie: 'de', workspaceDefault: 'es' })).toBe('de');
    expect(resolveLocale({ cookie: 'xx', workspaceDefault: 'es' })).toBe('es');
    expect(resolveLocale({})).toBe('en');
  });
});

describe('embedding model selection and same-model filtering', () => {
  const saved = { model: process.env.EMBEDDING_MODEL, key: process.env.VOYAGE_API_KEY };
  beforeEach(() => { process.env.VOYAGE_API_KEY = ''; });
  afterEach(() => {
    if (saved.model === undefined) delete process.env.EMBEDDING_MODEL; else process.env.EMBEDDING_MODEL = saved.model;
    if (saved.key === undefined) delete process.env.VOYAGE_API_KEY; else process.env.VOYAGE_API_KEY = saved.key;
  });

  it('defaults to the local model without a Voyage key', () => {
    delete process.env.EMBEDDING_MODEL;
    expect(activeEmbeddingTarget()).toEqual({ provider: 'local', model: LOCAL_EMBEDDING_MODEL });
  });

  it('selects the local multilingual model by alias', () => {
    process.env.EMBEDDING_MODEL = 'multilingual-minilm';
    expect(activeEmbeddingTarget()).toEqual({ provider: 'local', model: LOCAL_MULTILINGUAL_EMBEDDING_MODEL });
  });

  it('needs a Voyage key for Voyage models', () => {
    expect(() => targetForModel('voyage-law-2')).toThrow(/VOYAGE_API_KEY/);
    expect(targetForModel(LOCAL_MULTILINGUAL_EMBEDDING_MODEL).provider).toBe('local');
  });

  it('uses the chunk model, else the file metadata model (pre-Phase 6 chunks)', () => {
    expect(effectiveEmbeddingModel('voyage-law-2', { embeddingModel: LOCAL_EMBEDDING_MODEL })).toBe('voyage-law-2');
    expect(effectiveEmbeddingModel(null, { embeddingModel: LOCAL_EMBEDDING_MODEL })).toBe(LOCAL_EMBEDDING_MODEL);
    expect(effectiveEmbeddingModel(null, {})).toBeNull();
    expect(effectiveEmbeddingModel(null, null)).toBeNull();
    // A chunk of another model never matches the active model.
    const active = LOCAL_MULTILINGUAL_EMBEDDING_MODEL;
    expect(effectiveEmbeddingModel(LOCAL_EMBEDDING_MODEL, {}) === active).toBe(false);
  });
});
