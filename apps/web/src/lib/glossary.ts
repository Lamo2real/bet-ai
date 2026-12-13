/**
 * Plain-language glossary. Written so a 12-year-old can follow it.
 * Used by <InfoTip term="..."> and the Help page.
 */

export type GlossaryKey =
  | 'odds'
  | 'impliedProbability'
  | 'estimatedProbability'
  | 'confidence'
  | 'expectedValue'
  | 'stake'
  | 'exposure'
  | 'paperMode'
  | 'liveMode'
  | 'line'
  | 'overUnder'
  | 'margin'
  | 'closingLineValue'
  | 'brierScore'
  | 'fairClosingLineValue'
  | 'logLoss'
  | 'betsNeeded'
  | 'globalStop'
  | 'recommendationExpiry'
  | 'fairChance'
  | 'combinedChance'
  | 'variance'
  | 'kelly'
  | 'singleBet';

export interface GlossaryEntry {
  /** The word as shown in the app. */
  term: string;
  /** One sentence. Shown first. */
  short: string;
  /** A little more, with an example. */
  long: string;
}

export const GLOSSARY: Record<GlossaryKey, GlossaryEntry> = {
  odds: {
    term: 'Odds',
    short: 'How much you get back for every 1 you bet, if you win.',
    long: 'Odds of 3.00 mean a 10 EUR bet pays back 30 EUR if it wins: your 10 EUR plus 20 EUR profit. If it loses, you lose the 10 EUR.',
  },
  impliedProbability: {
    term: 'Implied probability',
    short: "The bookmaker's chance, worked out from the odds.",
    long: 'It is 1 divided by the odds. Odds of 4.00 imply a 25% chance (1 in 4). Bookmakers add a little extra for themselves, so this is usually a bit too high.',
  },
  estimatedProbability: {
    term: 'Our estimate',
    short: 'The chance we use for the value check and the stake.',
    long: 'When the bookmaker prices every result, it is our model\'s chance mixed with the market\'s fair chance (see Combined chance). Otherwise it is our model\'s chance alone. It is a best guess from data such as lineups, player roles, past matches and prices. It can be wrong. When it is higher than the bookmaker\'s chance, the bet may be good value.',
  },
  confidence: {
    term: 'Confidence',
    short: 'How much we trust our own estimate, from 1 to 100.',
    long: 'Confidence is not the chance of winning. A pick can have high confidence and still lose. It goes up when the lineup is confirmed, data is fresh and the model has been accurate before.',
  },
  expectedValue: {
    term: 'Expected value',
    short: 'What you would win or lose per 1 bet, on average, if you made this bet many times.',
    long: '+40% means that over many similar bets you would expect to get back about 1.40 for every 1 you put in. It is an estimate, not a promise. Any single bet can still lose.',
  },
  stake: {
    term: 'Stake',
    short: 'The amount of money you put on a bet.',
    long: 'If you bet 10 EUR, your stake is 10 EUR. You lose the stake if the bet loses. Your limits in Settings cap how big a stake can be.',
  },
  exposure: {
    term: 'Exposure',
    short: 'The total money in bets that have not finished yet.',
    long: 'If you have three open bets of 10 EUR each, your exposure is 30 EUR. That is the most you could lose right now. You can set a maximum in Settings.',
  },
  paperMode: {
    term: 'Paper mode',
    short: 'Practice mode. Bets are pretend and no real money moves.',
    long: 'Paper bets are tracked like real ones so you can see how the picks would have done, but nothing is sent to a bookmaker. Every account starts in paper mode.',
  },
  liveMode: {
    term: 'Live mode',
    short: 'Real money. Bets are sent to your bookmaker account.',
    long: 'Live mode is locked for now. It will only unlock when a bookmaker connection is verified and you switch it on yourself.',
  },
  line: {
    term: 'Line',
    short: 'The number a bet is measured against.',
    long: 'In "over 0.5 shots on target", the line is 0.5. The player needs at least 1 shot on target for "over" to win.',
  },
  overUnder: {
    term: 'Over / under',
    short: 'A bet on whether something will be more or less than the line.',
    long: '"Over 1.5 shots" wins with 2 or more shots. "Under 1.5 shots" wins with 0 or 1 shot. The .5 means there can never be a tie.',
  },
  margin: {
    term: 'Margin',
    short: 'The extra the bookmaker keeps for themselves.',
    long: 'If you add up the implied chances of every possible result, you get more than 100%. The amount above 100% is the margin. Lower margin means fairer odds for you.',
  },
  closingLineValue: {
    term: 'Closing line value',
    short: 'Did you get better odds than the final odds just before kick-off?',
    long: 'Odds move as people learn more. If you bet at 3.00 and the odds were 2.60 at kick-off, you beat the market. Doing that often is a good sign the picks are smart, even before results come in. It only counts if you beat the final price by more than the bookmaker\'s margin.',
  },
  brierScore: {
    term: 'Brier score',
    short: 'A score for how good our estimates are. Lower is better.',
    long: 'It compares each estimate with what really happened. 0 is perfect. Always guessing 50% scores 0.25. If we score below that, our estimates are better than a coin toss.',
  },
  fairClosingLineValue: {
    term: 'Price after the margin',
    short: 'Your odds compared with the final odds once the bookmaker\'s margin is taken out.',
    long: 'The final odds still include the bookmaker\'s margin. We take it out to get the fair final price. If your odds beat that fair price on average, you beat the margin, which is the part that matters. Beating it by about 3% or more over 500 bets is the main sign of an edge. It is still not a promise of profit.',
  },
  logLoss: {
    term: 'Log loss',
    short: 'Another score for how good our estimates are. Lower is better.',
    long: 'It punishes confident mistakes hard: saying 90% for something that does not happen costs a lot. Always guessing 50% scores about 0.69. Below that, our estimates are better than a coin toss.',
  },
  betsNeeded: {
    term: 'Bets needed',
    short: 'About how many finished bets before profit can tell skill from luck.',
    long: 'Luck is big in betting. With a 4% edge at odds near 2.00 it takes about 2,500 bets before the profit is clearly more than luck. Under a few hundred bets the profit says almost nothing, so watch the price you got compared with the final price instead.',
  },
  globalStop: {
    term: 'Stop betting',
    short: 'One switch that blocks every new bet straight away.',
    long: 'When stop betting is on, nothing can be placed, not even if you click Accept. Picks still arrive so you can read them. Turn it off in Settings when you are ready again.',
  },
  recommendationExpiry: {
    term: 'Pick expiry',
    short: 'Each pick is only good for a short time.',
    long: 'Odds and lineups change. After a pick expires you cannot accept it any more, because the price or the facts may be different now. A new pick is made if it still looks good.',
  },
  fairChance: {
    term: 'Fair chance',
    short: "The bookmaker's chance with their extra (margin) taken out.",
    long: 'Add up the implied chances of every result, then divide each one by that total. At odds of 2.10, 3.40 and 3.60 the chances add up to 104.8%, so a 47.6% chance becomes a fair 45.4%.',
  },
  combinedChance: {
    term: 'Combined chance',
    short: 'Our model and the market mixed together. We lean on the market because it is usually right.',
    long: "A new model is often less accurate than the market. So we mix our model's chance with the market's fair chance and give the market more say. If our model says 30% and the market 22%, the combined chance is about 24%. The value check and the stake use the combined chance. The mix is fixed for now, not learned from real results.",
  },
  variance: {
    term: 'Luck (variance)',
    short: 'How much results swing by chance, even when the picks are good.',
    long: 'With an edge of about 4% at odds near 2.00, it takes about 2,500 bets before profit stands out from luck. After a few hundred bets, a winning or losing run says very little about skill.',
  },
  kelly: {
    term: 'Kelly (bet sizing)',
    short: 'A formula that makes a bet bigger when our chance beats the price by more.',
    long: 'Full Kelly assumes our chances are exactly right. They are estimates, so full Kelly bets too much, and twice the Kelly amount grows nothing even with a real edge. Using a quarter to a half of it keeps bets calmer.',
  },
  singleBet: {
    term: 'Single bet',
    short: 'One bet on one result. The app only suggests singles.',
    long: 'An accumulator joins several bets into one. The bookmaker\'s margin is paid on every part (leg), so it multiplies. Unless every leg is good value on its own, an accumulator makes the price worse for you.',
  },
};

export function glossary(key: GlossaryKey): GlossaryEntry {
  return GLOSSARY[key];
}
