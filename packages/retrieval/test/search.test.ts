import { describe, expect, it } from 'vitest';
import { rrfFuse, toVectorLiteral } from '../src/search.js';
import { batchTexts, padTo } from '../src/embed.js';

describe('rrfFuse', () => {
  it('rewards items ranked well in both lists', () => {
    const fused = rrfFuse([['a', 'b', 'c'], ['c', 'a', 'd']]);
    expect(fused.map((f) => f.id)).toEqual(['a', 'c', 'b', 'd']);
    expect(fused[0].score).toBeCloseTo(1 / 61 + 1 / 62, 10);
    expect(fused[3].score).toBeCloseTo(1 / 63, 10);
  });

  it('handles empty lists and duplicates within a list', () => {
    expect(rrfFuse([[], []])).toEqual([]);
    const fused = rrfFuse([['x', 'x', 'y']]);
    expect(fused).toHaveLength(2);
    expect(fused[0]).toEqual({ id: 'x', score: 1 / 61 });
    expect(fused[1].score).toBeCloseTo(1 / 63, 10);
  });

  it('respects the k constant', () => {
    expect(rrfFuse([['a']], 0)[0].score).toBe(1);
  });
});

describe('embedding helpers', () => {
  it('zero-pads to 1024 dims and preserves cosine', () => {
    const v = padTo([0.6, 0.8]);
    expect(v).toHaveLength(1024);
    expect(v.slice(0, 2)).toEqual([0.6, 0.8]);
    expect(v.slice(2).every((x) => x === 0)).toBe(true);
  });
  it('batches by count and chars', () => {
    expect(batchTexts(['aa', 'bb', 'cc', 'dd', 'ee'], 2, 1000)).toEqual([['aa', 'bb'], ['cc', 'dd'], ['ee']]);
    expect(batchTexts(['aaaa', 'bbbb', 'c'], 10, 5)).toEqual([['aaaa'], ['bbbb', 'c']]);
  });
  it('formats pgvector literals', () => {
    expect(toVectorLiteral([1, 0.5, NaN])).toBe('[1,0.5,0]');
  });
});
