/**
 * Paper adapter: simulates a bookmaker. It never contacts anyone and never
 * moves money. It accepts every bet at the requested (current) odds and
 * returns a reference like "PAPER-1a2b3c4d".
 */
import type { BetIntent } from '@bet-ai/core';
import type { BookmakerAdapter, StatusResult, SubmitResult } from './types.js';

export class PaperAdapter implements BookmakerAdapter {
  readonly key = 'paper';
  readonly mode = 'PAPER' as const;
  readonly capabilities = Object.freeze({
    BET_PLACEMENT: 'SUPPORTED',
    BALANCE: 'SUPPORTED',
    BET_HISTORY: 'SUPPORTED',
    STATUS_RECONCILIATION: 'SUPPORTED',
  } as const);

  private readonly placed = new Map<string, string>();

  async submit(intent: BetIntent): Promise<SubmitResult> {
    const reference = `PAPER-${intent.id.replace(/-/g, '').slice(0, 8)}`;
    this.placed.set(reference, intent.requestedOdds);
    return {
      status: 'ACCEPTED',
      platformReference: reference,
      acceptedOdds: intent.requestedOdds,
      acceptedStake: intent.stake.amount,
      raw: { simulated: true, note: 'Paper bet. Nothing was sent to a bookmaker.' },
    };
  }

  async getStatus(platformReference: string): Promise<StatusResult> {
    const odds = this.placed.get(platformReference);
    return odds ? { status: 'ACCEPTED', acceptedOdds: odds } : { status: 'NOT_FOUND' };
  }
}
