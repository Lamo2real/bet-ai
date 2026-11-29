import { describe, expect, it } from 'vitest';
import {
  BET_INTENT_TRANSITIONS,
  IllegalTransitionError,
  blocksResubmission,
  canTransition,
  isTerminal,
  transition,
} from './stateMachine.js';
import { BetIntent, BetIntentState } from './schemas.js';
import { NOW, demoIntent } from './testing/fixtures.js';

const LEGAL: [BetIntentState, BetIntentState][] = [
  ['CREATED', 'AWAITING_USER'],
  ['AWAITING_USER', 'ACCEPTED_BY_USER'],
  ['ACCEPTED_BY_USER', 'REVALIDATING'],
  ['REVALIDATING', 'AWAITING_USER'],
  ['REVALIDATING', 'FAILED'],
  ['REVALIDATING', 'SUBMISSION_PENDING'],
  ['SUBMISSION_PENDING', 'BOOKMAKER_ACCEPTED'],
  ['SUBMISSION_PENDING', 'BOOKMAKER_REJECTED'],
  ['SUBMISSION_PENDING', 'SUBMISSION_UNKNOWN'],
  ['SUBMISSION_UNKNOWN', 'BOOKMAKER_ACCEPTED'],
  ['SUBMISSION_UNKNOWN', 'BOOKMAKER_REJECTED'],
  ['SUBMISSION_UNKNOWN', 'FAILED'],
  ['BOOKMAKER_ACCEPTED', 'SETTLED'],
  ['BOOKMAKER_ACCEPTED', 'VOIDED'],
];

const ILLEGAL: [BetIntentState, BetIntentState][] = [
  ['CREATED', 'SUBMISSION_PENDING'],
  ['AWAITING_USER', 'SUBMISSION_PENDING'],
  ['ACCEPTED_BY_USER', 'SUBMISSION_PENDING'],
  ['SUBMISSION_PENDING', 'SUBMISSION_PENDING'],
  ['SUBMISSION_UNKNOWN', 'SUBMISSION_PENDING'],
  ['BOOKMAKER_REJECTED', 'SUBMISSION_PENDING'],
  ['FAILED', 'AWAITING_USER'],
  ['SETTLED', 'VOIDED'],
  ['VOIDED', 'SETTLED'],
  ['SUBMISSION_PENDING', 'SETTLED'],
  ['SUBMISSION_UNKNOWN', 'SETTLED'],
];

describe('bet intent state machine', () => {
  it('table matches ARCHITECTURE.md section 6 exactly', () => {
    const fromTable = Object.entries(BET_INTENT_TRANSITIONS).flatMap(([from, tos]) => tos.map((to) => `${from}>${to}`));
    expect(fromTable.sort()).toEqual(LEGAL.map(([a, b]) => `${a}>${b}`).sort());
    expect(Object.keys(BET_INTENT_TRANSITIONS).sort()).toEqual([...BetIntentState.options].sort());
  });

  it.each(LEGAL)('allows %s to %s', (from, to) => {
    expect(canTransition(from, to)).toBe(true);
    const next = transition(demoIntent({ state: from }), to, 'because', '2026-11-29T18:05:00Z');
    expect(next.state).toBe(to);
    expect(next.stateReason).toBe('because');
    expect(next.updatedAtUtc).toBe('2026-11-29T18:05:00Z');
    expect(next.history.at(-1)).toEqual({ from, to, atUtc: '2026-11-29T18:05:00Z', reason: 'because' });
    expect(() => BetIntent.parse(next)).not.toThrow();
  });

  it.each(ILLEGAL)('rejects %s to %s', (from, to) => {
    expect(canTransition(from, to)).toBe(false);
    expect(() => transition(demoIntent({ state: from }), to, null, NOW)).toThrow(IllegalTransitionError);
  });

  it('does not mutate the input intent', () => {
    const intent = demoIntent();
    const copy = structuredClone(intent);
    const next = transition(intent, 'AWAITING_USER', null, NOW);
    expect(intent).toEqual(copy);
    expect(next).not.toBe(intent);
    expect(next.history).toHaveLength(2);
  });

  it('records the full history of a happy path', () => {
    let i = demoIntent();
    for (const s of ['AWAITING_USER', 'ACCEPTED_BY_USER', 'REVALIDATING', 'SUBMISSION_PENDING', 'BOOKMAKER_ACCEPTED', 'SETTLED'] as const) {
      i = transition(i, s, null, NOW);
    }
    expect(i.history.map((h) => h.to)).toEqual([
      'CREATED',
      'AWAITING_USER',
      'ACCEPTED_BY_USER',
      'REVALIDATING',
      'SUBMISSION_PENDING',
      'BOOKMAKER_ACCEPTED',
      'SETTLED',
    ]);
  });

  it('knows terminal and resubmission-blocking states', () => {
    expect(BetIntentState.options.filter(isTerminal).sort()).toEqual(['BOOKMAKER_REJECTED', 'FAILED', 'SETTLED', 'VOIDED']);
    expect(BetIntentState.options.filter(blocksResubmission).sort()).toEqual([
      'BOOKMAKER_ACCEPTED',
      'SETTLED',
      'SUBMISSION_PENDING',
      'SUBMISSION_UNKNOWN',
    ]);
    for (const s of BetIntentState.options.filter(isTerminal)) expect(BET_INTENT_TRANSITIONS[s]).toHaveLength(0);
  });

  it('error carries from and to', () => {
    expect.assertions(3);
    try {
      transition(demoIntent({ state: 'SETTLED' }), 'VOIDED', null, NOW);
    } catch (e) {
      expect(e).toBeInstanceOf(IllegalTransitionError);
      expect((e as IllegalTransitionError).from).toBe('SETTLED');
      expect((e as IllegalTransitionError).to).toBe('VOIDED');
    }
  });
});
