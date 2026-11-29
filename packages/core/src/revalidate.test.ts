import { describe, expect, it } from 'vitest';
import { type RevalidateInput, revalidate } from './revalidate.js';
import { defaultSettings } from './settings.js';
import { NOW, demoQuote, demoRecommendation } from './testing/fixtures.js';

const rec = demoRecommendation();
const input = (over: Partial<RevalidateInput> = {}): RevalidateInput => ({
  recommendation: rec,
  currentQuote: demoQuote(),
  currentMarket: { ...rec.market },
  settings: defaultSettings(),
  now: NOW,
  seenOdds: '5.00',
  ...over,
});

describe('revalidate', () => {
  it('OK when nothing changed', () => {
    expect(revalidate(input())).toEqual({ status: 'OK', acceptedOdds: '5.00', oddsChange: '0.0000', notes: [] });
  });

  it('OK at a small drop within tolerance (3%)', () => {
    const r = revalidate(input({ currentQuote: demoQuote({ odds: '4.85' }) }));
    expect(r.status).toBe('OK');
    if (r.status === 'OK') expect(r.oddsChange).toBe('-0.0300');
  });

  it('NEEDS_REAPPROVAL when odds drop beyond tolerance', () => {
    const r = revalidate(input({ currentQuote: demoQuote({ odds: '4.80' }) }));
    expect(r).toMatchObject({ status: 'NEEDS_REAPPROVAL', code: 'ODDS_DROPPED', newOdds: '4.80' });
  });

  it('OK at a better price when odds rise, and records it', () => {
    const r = revalidate(input({ currentQuote: demoQuote({ odds: '5.50' }) }));
    expect(r.status).toBe('OK');
    if (r.status === 'OK') {
      expect(r.acceptedOdds).toBe('5.50');
      expect(r.oddsChange).toBe('0.1000');
      expect(r.notes[0]).toContain('better price');
    }
  });

  it('BLOCKED when suspended or closed', () => {
    expect(revalidate(input({ currentQuote: demoQuote({ marketStatus: 'SUSPENDED' }) }))).toMatchObject({ status: 'BLOCKED', code: 'MARKET_SUSPENDED' });
    expect(revalidate(input({ currentQuote: demoQuote({ marketStatus: 'CLOSED' }) }))).toMatchObject({ status: 'BLOCKED', code: 'MARKET_CLOSED' });
  });

  it('BLOCKED when expired by time or by age setting', () => {
    expect(revalidate(input({ now: '2026-11-29T18:20:00Z' }))).toMatchObject({ status: 'BLOCKED', code: 'EXPIRED' });
    const longLived = demoRecommendation({ expiresAtUtc: '2026-11-30T18:00:00Z' });
    expect(revalidate(input({ recommendation: longLived, now: '2026-11-29T18:21:00Z' }))).toMatchObject({ status: 'BLOCKED', code: 'EXPIRED' });
  });

  it('BLOCKED when no price or market gone', () => {
    expect(revalidate(input({ currentQuote: null }))).toMatchObject({ status: 'BLOCKED', code: 'NO_PRICE' });
    expect(revalidate(input({ currentMarket: null }))).toMatchObject({ status: 'BLOCKED', code: 'MARKET_GONE' });
  });

  it('NEEDS_REAPPROVAL when the line changed', () => {
    expect(revalidate(input({ currentMarket: { ...rec.market, line: '1.5' } }))).toMatchObject({ status: 'NEEDS_REAPPROVAL', code: 'LINE_CHANGED' });
  });

  it('treats "0.50" and "0.5" as the same line', () => {
    expect(revalidate(input({ currentMarket: { ...rec.market, line: '0.50' } })).status).toBe('OK');
  });

  it('NEEDS_REAPPROVAL when selection, settlement, player, bookmaker or type changed', () => {
    expect(revalidate(input({ currentMarket: { ...rec.market, selection: 'UNDER' } }))).toMatchObject({ code: 'SELECTION_CHANGED' });
    expect(revalidate(input({ currentMarket: { ...rec.market, settlementRules: 'Extra time included.' } }))).toMatchObject({ code: 'SETTLEMENT_CHANGED' });
    expect(revalidate(input({ currentPlayerId: 'pl-demo-2' }))).toMatchObject({ code: 'PLAYER_CHANGED' });
    expect(revalidate(input({ currentQuote: demoQuote({ bookmaker: 'DemoBook Beta' }) }))).toMatchObject({ code: 'BOOKMAKER_CHANGED' });
    expect(revalidate(input({ currentMarket: { ...rec.market, type: 'PLAYER_SHOTS' } }))).toMatchObject({ code: 'MARKET_TYPE_CHANGED' });
  });

  it('compares against the odds the user saw', () => {
    // User saw 5.20, now 5.00: drop of 3.85%, beyond 3%.
    expect(revalidate(input({ seenOdds: '5.20' }))).toMatchObject({ status: 'NEEDS_REAPPROVAL', code: 'ODDS_DROPPED' });
  });
});
