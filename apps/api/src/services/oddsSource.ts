/**
 * Where ACCEPT BET gets the current price from.
 * DemoOddsSource reads the latest odds_snapshots row (DEMO data). A licensed
 * odds feed or bookmaker API will implement the same interface later.
 * Tests can wrap it to simulate odds moving or markets closing.
 */
import type { MarketSpec, OddsQuote } from '@bet-ai/core';
import type { Db } from '../db/client.js';
import { latestSnapshot, selectionInfos, snapshotToQuote } from './lookups.js';

export interface CurrentQuote {
  quote: OddsQuote | null;
  market: MarketSpec | null;
  playerId: string | null;
}

export interface OddsSource {
  readonly name: string;
  /** Latest price and market terms for one selection. */
  currentQuote(db: Db, marketSelectionId: string, now: Date): Promise<CurrentQuote>;
}

export class DemoOddsSource implements OddsSource {
  readonly name = 'DEMO odds (latest stored snapshot)';

  async currentQuote(db: Db, marketSelectionId: string, now: Date): Promise<CurrentQuote> {
    const info = (await selectionInfos(db, [marketSelectionId])).get(marketSelectionId);
    if (!info) return { quote: null, market: null, playerId: null };
    const snap = await latestSnapshot(db, marketSelectionId, now);
    return {
      quote: snap ? snapshotToQuote(snap, info.bookmaker) : null,
      market: info.market,
      playerId: info.playerId,
    };
  }
}
