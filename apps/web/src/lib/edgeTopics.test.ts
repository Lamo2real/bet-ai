import { describe, expect, it } from 'vitest';
import { EDGE_TOPICS } from './edgeTopics';
import { GLOSSARY } from './glossary';
import { SUPPORT_CONTACTS } from './responsibleGambling';

const all = EDGE_TOPICS.flatMap((t) => [t.q, ...t.a]).join('\n');

describe('How betting edge works (Help)', () => {
  it('covers every topic from the research report', () => {
    for (const needle of [
      /hit rate is not the goal/,
      /104\.8%/,
      /\+4\.4%/,
      /closing line value/i,
      /2,500 bets/,
      /quarter to a half of Kelly/,
      /accumulator/i,
      /5 to 8 seconds/,
      /limit or close accounts/,
      /someone else's name/,
    ]) {
      expect(all).toMatch(needle);
    }
  });

  it('uses no bookmaker brand names and no dashes as punctuation', () => {
    const text = [all, ...Object.values(GLOSSARY).flatMap((g) => [g.term, g.short, g.long])].join('\n');
    expect(text).not.toMatch(/pinnacle|betfair|bet365|1xbet/i);
    expect(text).not.toMatch(/[–—]|\s--\s/);
  });

  it('never promises profit', () => {
    expect(all).not.toMatch(/guaranteed|sure win|risk-free/i);
  });

  it('keeps support contacts in one place', () => {
    expect(SUPPORT_CONTACTS.map((c) => c.region)).toEqual(['UK', 'US']);
  });
});
