/**
 * Bet execution worker (AWS Lambda behind the execution SQS queue).
 *
 * Placeholder. In paper mode, bets are placed inside the Dashboard API by the
 * paper adapter (src/services/execution.ts). Real-money execution, with its own
 * IAM role and bookmaker secrets, is built in Stage 7 only, after a verified
 * official bookmaker API exists. Until then this handler refuses every message,
 * so nothing can ever be placed through it.
 */
export const EXECUTION_DISABLED_MESSAGE = 'The bet execution worker is not enabled until Stage 7. No bet was placed.';

export const handler = async (): Promise<never> => {
  throw new Error(EXECUTION_DISABLED_MESSAGE);
};
