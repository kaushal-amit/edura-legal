import { describe, expect, it } from 'vitest';
import { cleanTitle } from '../src/misc.js';

describe('thread titles', () => {
  it('strips labels, quotes, markdown and trailing punctuation, keeping one line', () => {
    expect(cleanTitle('Title: "Force Majeure Clause Explained"', 'q')).toBe('Force Majeure Clause Explained');
    expect(cleanTitle('**Indemnity Caps in SaaS Deals.**\nExtra line', 'q')).toBe('Indemnity Caps in SaaS Deals');
    expect(cleanTitle('“Termination Rights Overview”', 'q')).toBe('Termination Rights Overview');
  });
  it('falls back to the message when the model returns nothing usable', () => {
    expect(cleanTitle('', 'What is a force majeure clause?').length).toBeGreaterThan(0);
    expect(cleanTitle(undefined, 'Draft an NDA').length).toBeGreaterThan(0);
  });
});
