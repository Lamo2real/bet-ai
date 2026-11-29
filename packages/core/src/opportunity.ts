/**
 * Turns a probability estimate plus a price into a decision:
 * RECOMMEND, NO_BET or INSUFFICIENT_DATA.
 *
 * A tactical signal (for example a role change) is never enough on its own:
 * the expected value against the actual price must clear the user's minimum.
 */
import { D, dec, fmt4, oddsDec, probDec } from './decimal.js';
import type { ConfidenceResult } from './confidence.js';
import { CONFIDENCE_FACTOR_LABELS } from './confidence.js';
import { expectedValue, impliedProbability, marginAdjustedProbabilities, probabilityToFraction } from './odds.js';
import type { MarketType, OddsQuote, Settings } from './schemas.js';

export interface OpportunityEstimate {
  market: MarketType;
  line: string | null;
  selection: string;
  /** Estimated probability, decimal string. */
  probability: string;
}

export interface OpportunityInput {
  estimate: OpportunityEstimate;
  /** The price we would take. */
  quote: OddsQuote;
  /** Prices for the exact same selection at other bookmakers. */
  comparableQuotes: OddsQuote[];
  /**
   * Every selection of the same market at the quote's bookmaker (for example
   * YES and NO), with the index of our selection. Only pass when the market is
   * complete; otherwise the margin-adjusted probability is null.
   */
  completeMarketOdds?: { odds: string[]; selectionIndex: number } | null;
  confidence: ConfidenceResult;
  settings: Settings;
}

export type OpportunityResult =
  | {
      kind: 'RECOMMEND';
      impliedProbability: string;
      marginAdjustedProbability: string | null;
      expectedValue: string;
      confidence: number;
      reasons: string[];
      risks: string[];
    }
  | { kind: 'NO_BET'; reasons: string[] }
  | { kind: 'INSUFFICIENT_DATA'; reasons: string[] };

const pct = (x: string): string => `${new D(x).mul(100).toDecimalPlaces(1).toString()}%`;

export function evaluateOpportunity(input: OpportunityInput): OpportunityResult {
  const { estimate, quote, settings, confidence } = input;

  if (confidence.insufficient) return { kind: 'INSUFFICIENT_DATA', reasons: [...confidence.reasons] };
  let p: InstanceType<typeof D>;
  try {
    p = probDec(estimate.probability, 'estimated probability');
    oddsDec(quote.odds);
  } catch (e) {
    return { kind: 'INSUFFICIENT_DATA', reasons: [(e as Error).message] };
  }

  if (quote.marketStatus !== 'OPEN') {
    return { kind: 'NO_BET', reasons: ['The bookmaker is not taking bets on this right now.'] };
  }
  if (!settings.picks.markets.includes(estimate.market)) {
    return { kind: 'NO_BET', reasons: ['You switched off this type of bet in Settings.'] };
  }

  const implied = impliedProbability(quote.odds);
  const ev = expectedValue(p.toString(), quote.odds);
  let marginAdjusted: string | null = null;
  const cm = input.completeMarketOdds;
  if (cm && cm.odds.length >= 2 && cm.selectionIndex >= 0 && cm.selectionIndex < cm.odds.length) {
    marginAdjusted = marginAdjustedProbabilities(cm.odds)[cm.selectionIndex] ?? null;
  }

  const noBet: string[] = [];
  if (dec(ev).lt(dec(settings.picks.minExpectedValue))) {
    noBet.push(
      `The price is not good enough. We expect ${pct(ev)} per bet on average, but you asked for at least ${pct(settings.picks.minExpectedValue)}.`,
    );
  }
  if (confidence.score < settings.picks.minConfidence) {
    noBet.push(`We only trust this analysis ${confidence.score} out of 100. You asked for at least ${settings.picks.minConfidence}.`);
  }
  if (noBet.length > 0) return { kind: 'NO_BET', reasons: noBet };

  const reasons = [
    `We think this happens about ${probabilityToFraction(p.toString())} times. The odds of ${quote.odds} only need ${probabilityToFraction(implied)}.`,
    `If our estimate is right, you win back on average ${pct(ev)} more than you bet, over many bets like this.`,
  ];
  if (marginAdjusted !== null) {
    reasons.push(`Without the bookmaker's built-in margin, the price means about ${probabilityToFraction(marginAdjusted)}.`);
  }

  const risks = ['This is an estimate, not a guarantee. You can lose the whole stake.'];
  if (quote.dataSource === 'DEMO') risks.unshift('DEMO data: this is a made-up price for practice, not a real bookmaker offer.');
  if (marginAdjusted !== null && dec(marginAdjusted).gte(p)) {
    risks.push('The fair market price thinks this is at least as likely as we do, so our edge may be smaller than it looks.');
  }
  const best = input.comparableQuotes
    .filter((q) => q.marketStatus === 'OPEN')
    .reduce<OddsQuote | null>((b, q) => (b === null || dec(q.odds).gt(dec(b.odds)) ? q : b), null);
  if (best && dec(best.odds).gt(dec(quote.odds))) {
    risks.push(`${best.bookmaker} pays more for the same bet (${best.odds} instead of ${quote.odds}).`);
  }
  for (const f of confidence.factors) {
    if (f.score < 50) risks.push(`Weak point: ${CONFIDENCE_FACTOR_LABELS[f.key]} ${f.note}`);
  }

  return {
    kind: 'RECOMMEND',
    impliedProbability: implied,
    marginAdjustedProbability: marginAdjusted,
    expectedValue: fmt4(dec(ev)),
    confidence: confidence.score,
    reasons,
    risks,
  };
}
