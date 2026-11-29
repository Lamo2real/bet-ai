/**
 * Stake sizing. Decides how much to bet, then applies the caps:
 * the "biggest single bet" limit and the money actually available.
 * Stakes are rounded DOWN to cents so they never break a cap.
 */
import { D, type Dec, type DecimalInput, dec, fmtStake, minDec, oddsDec, probDec } from './decimal.js';
import type { Money, Settings } from './schemas.js';

export type StakeCap = 'MAX_STAKE_PER_BET' | 'AVAILABLE_BALANCE';

export interface StakeInput {
  settings: Settings;
  /** Total bankroll used for percentage and Kelly sizing. */
  bankroll: Money;
  /** Money available to bet right now; null when unknown (no cap applied). */
  available: Money | null;
  /** Estimated probability that the bet wins (decimal string). */
  probability: DecimalInput;
  /** Decimal odds being taken. */
  odds: DecimalInput;
}

export interface StakeResult {
  stake: Money;
  method: Settings['money']['stake']['method'];
  /** Stake before caps, 2 dp rounded down. */
  uncappedAmount: string;
  /** Which cap reduced the stake, if any. */
  cappedBy: StakeCap | null;
  /** Plain-language explanation for the UI. */
  explanation: string;
}

/** Kelly fraction f* = (pO - 1) / (O - 1). Can be negative (no edge). */
export function kellyFraction(probability: DecimalInput, odds: DecimalInput): string {
  const p = probDec(probability);
  const o = oddsDec(odds);
  return p.mul(o).minus(1).div(o.minus(1)).toDecimalPlaces(6).toFixed(6);
}

export function computeStake(input: StakeInput): StakeResult {
  const { settings } = input;
  const currency = settings.money.currency;
  for (const [label, m] of [
    ['bankroll', input.bankroll],
    ['available balance', input.available],
  ] as const) {
    if (m && m.currency !== currency) {
      throw new RangeError(`The ${label} is in ${m.currency} but your settings use ${currency}.`);
    }
  }
  const method = settings.money.stake.method;
  const bankroll = dec(input.bankroll.amount, 'bankroll');
  let raw: Dec;
  let why: string;

  switch (method) {
    case 'FIXED': {
      raw = dec(settings.money.stake.fixedAmount, 'fixed stake');
      why = `You chose a fixed stake of ${currency} ${fmtStake(raw)} per bet.`;
      break;
    }
    case 'PERCENT_OF_BANKROLL': {
      // percentOfBankroll is a percentage: "1.00" means 1% of the bankroll.
      const pct = dec(settings.money.stake.percentOfBankroll, 'percent of bankroll');
      raw = bankroll.mul(pct).div(100);
      why = `You chose ${pct.toString()}% of your bankroll (${currency} ${fmtStake(bankroll)}).`;
      break;
    }
    case 'FRACTIONAL_KELLY': {
      const f = new D(kellyFraction(input.probability, input.odds));
      const fraction = dec(settings.money.stake.kellyFraction, 'Kelly fraction');
      if (f.lte(0)) {
        raw = new D(0);
        why = 'The Kelly formula says there is no edge here, so the stake is 0.';
      } else {
        raw = bankroll.mul(f).mul(fraction);
        why =
          `The Kelly formula (a way to size bets by how big the edge is) suggests ${f.mul(100).toDecimalPlaces(2).toString()}% ` +
          `of your bankroll. You use ${fraction.mul(100).toDecimalPlaces(0).toString()}% of that to be careful.`;
      }
      break;
    }
  }
  if (raw.lt(0)) raw = new D(0);

  const uncapped = new D(fmtStake(raw));
  let amount = uncapped;
  let cappedBy: StakeCap | null = null;

  const maxStake = dec(settings.money.limits.maxStakePerBet, 'max stake per bet');
  if (amount.gt(maxStake)) {
    amount = maxStake;
    cappedBy = 'MAX_STAKE_PER_BET';
    why += ` That is more than your biggest-bet limit, so it is cut to ${currency} ${fmtStake(maxStake)}.`;
  }
  if (input.available) {
    const avail = minDec(dec(input.available.amount, 'available balance'), maxStake);
    const availNonNeg = avail.lt(0) ? new D(0) : avail;
    if (amount.gt(availNonNeg)) {
      amount = availNonNeg;
      cappedBy = 'AVAILABLE_BALANCE';
      why += ` You only have ${currency} ${fmtStake(availNonNeg)} available, so the stake is cut to that.`;
    }
  }

  return {
    stake: { amount: fmtStake(amount), currency },
    method,
    uncappedAmount: fmtStake(uncapped),
    cappedBy,
    explanation: `${why} Final stake: ${currency} ${fmtStake(amount)}.`,
  };
}
