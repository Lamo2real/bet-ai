/**
 * "How betting edge works": the research the app is built on, in plain words.
 * Source: docs/EDGE_RESEARCH.md. No bookmaker brand names. Not financial advice.
 */
export interface EdgeTopic {
  /** The question, shown as the expander title. */
  q: string;
  /** Paragraphs of the answer. */
  a: string[];
}

export const EDGE_TOPICS: EdgeTopic[] = [
  {
    q: 'The price matters more than picking winners',
    a: [
      'Winning at betting is not about guessing who wins most often. It is about finding prices that are better than the real chance.',
      'A pick that wins 70% of the time still loses money if the odds were too short. A pick that wins only 20% of the time can make money if the odds were long enough. So a high hit rate is not the goal: a good price is.',
    ],
  },
  {
    q: "Taking out the bookmaker's extra (margin)",
    a: [
      'The chance hidden in odds is 1 divided by the odds. Add up the chances of every result and you get more than 100%. The part above 100% is what the bookmaker keeps (the margin).',
      'Example: a match at 2.10, 3.40 and 3.60. The chances are 47.6%, 29.4% and 27.8%, which add up to 104.8%. Divide each by 104.8% and you get the fair chances: 45.4%, 28.1% and 26.5%. That is what the app calls the fair chance.',
    ],
  },
  {
    q: 'Expected value: what a bet is worth on average',
    a: [
      'Expected value is the fair chance times the odds, minus 1. If the fair chance is 45.4% and another bookmaker offers 2.30, the value is 0.454 × 2.30 − 1 = +4.4%.',
      'That means about 4.40 back for every 100 bet, on average over many similar bets. It is an estimate, and any single bet can still lose. The app only shows picks where this estimate is clearly above zero.',
    ],
  },
  {
    q: 'Beating the final price (closing line value)',
    a: [
      'Closing line value compares the odds you got with the last odds before kick-off. If you often get better odds than the final price, the picks are probably finding something real, even before results come in.',
      'It is a sign, not a promise. To make money you need to beat the final price by more than the margin. That is why Results shows it next to profit.',
    ],
  },
  {
    q: 'Luck: why a few hundred bets prove almost nothing',
    a: [
      'Real edges are small, often 2% to 5%. With an edge of about 4% at odds near 2.00, it takes about 2,500 bets before profit stands out from luck.',
      'Under a few hundred bets, a winning or losing run says very little about skill. Expect losing weeks even when the picks are good, and do not judge a strategy on a short streak.',
    ],
  },
  {
    q: 'How big each bet should be (fractional Kelly)',
    a: [
      'Kelly is a formula that makes a bet bigger when the edge is bigger. In the example above it says about 3.5% of your betting money.',
      'Our chances are estimates, and estimates make full Kelly bet too much. Betting twice the Kelly amount grows nothing at all, even with a real edge. Using a quarter to a half of Kelly (here about 0.9% to 1.7%) is calmer. You choose the share in Settings, and your limits always cap the stake.',
    ],
  },
  {
    q: 'Why the app only suggests single bets',
    a: [
      'An accumulator joins several bets into one. The bookmaker takes a margin on every part (leg), so the margins multiply.',
      'Unless every leg is good value on its own, an accumulator is the opposite of an edge. So the app suggests one bet on one result at a time.',
    ],
  },
  {
    q: 'Why there are no bets during the match (in-play)',
    a: [
      'Live TV and streams run about 5 to 8 seconds behind the real match. Bookmakers know this: they pause markets and delay accepting bets to cover the gap.',
      'So someone watching at home cannot get in before the price moves. The app only looks at bets before kick-off.',
    ],
  },
  {
    q: 'Why winning accounts get limited',
    a: [
      'Many bookmakers limit or close accounts that keep beating them. This is legal in many countries. They look at behaviour more than profit: often beating the final price, betting only on outlier prices, odd stake sizes and betting seconds after news.',
      'Sharp bookmakers and exchanges take winning bettors, but their prices leave smaller edges. Plan for limits from the start and do not rely on any one account.',
    ],
  },
  {
    q: "Never use accounts in other people's names",
    a: [
      "Opening accounts in someone else's name, or more than one account of your own, breaks bookmaker terms. It can end with your balance taken away.",
      'The app never supports this and has no feature for it. Only use accounts in your own name.',
    ],
  },
];
