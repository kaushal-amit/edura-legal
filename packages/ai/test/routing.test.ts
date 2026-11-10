import { afterEach, describe, expect, it } from 'vitest';
import { modelFor, resolveTier } from '../src/routing.js';

const saved = { ...process.env };
afterEach(() => { process.env = { ...saved }; });

describe('model routing', () => {
  it('uses env model ids per tier', () => {
    process.env.MODEL_DEEP = 'claude-opus-5-5';
    process.env.MODEL_STANDARD = 'claude-sonnet-5-5';
    process.env.MODEL_FAST = 'claude-haiku-5-5';
    expect(modelFor('deep')).toBe('claude-opus-5-5');
    expect(modelFor('standard')).toBe('claude-sonnet-5-5');
    expect(modelFor('fast')).toBe('claude-haiku-5-5');
  });

  it('falls back to defaults when env is empty', () => {
    process.env.MODEL_STANDARD = '';
    expect(modelFor('standard')).toBe('claude-sonnet-5-5');
  });

  it('falls back to the closest allowed tier', () => {
    expect(resolveTier('deep', ['fast', 'standard'])).toBe('standard');
    expect(resolveTier('fast', ['deep'])).toBe('deep');
    expect(resolveTier('fast', ['standard', 'deep'])).toBe('standard');
    // tie: prefer the more capable tier
    expect(resolveTier('standard', ['fast', 'deep'])).toBe('deep');
    expect(resolveTier('standard', [])).toBe('standard');
    expect(resolveTier('standard', undefined)).toBe('standard');
    process.env.MODEL_STANDARD = 'm-std';
    expect(modelFor('deep', ['standard'])).toBe('m-std');
  });
});
