/**
 * Plain words for the audit log ("Recent activity" on System health).
 * The API sends machine codes such as BET_SETTLED. A person should never see those.
 * Every code the backend can write is listed here (a test scans backend/src to keep it so).
 */
import { UNSURE_TEXT } from '../components/features/common/labels';

export const AUDIT_ACTION_TEXT: Record<string, string> = {
  ACCEPT_BLOCKED: 'Bet blocked',
  ACCEPT_NEEDS_REAPPROVAL: 'Needs your OK again',
  BET_INTENT_CREATED: 'Bet started',
  BET_CREATED: 'Bet prepared',
  BET_AWAITING_USER: 'Waiting for your OK',
  BET_ACCEPTED_BY_USER: 'You accepted the bet',
  BET_REVALIDATING: 'Checking the price again',
  BET_SUBMISSION_PENDING: 'Sending the bet',
  BET_BOOKMAKER_ACCEPTED: 'Bet placed',
  BET_BOOKMAKER_REJECTED: 'Bookmaker said no',
  BET_SUBMISSION_UNKNOWN: UNSURE_TEXT.label,
  BET_LATE_ANSWER: 'Late answer from the bookmaker (kept for review)',
  BET_LATE_ACCEPT_CONFLICT: 'Bookmaker said yes too late: please check this bet',
  BET_QUEUE_MESSAGE_IGNORED: 'Repeated send ignored (the bet is never placed twice)',
  BET_FAILED: 'Bet not placed',
  BET_SETTLED: 'Bet finished',
  BET_VOIDED: 'Bet cancelled',
  RECOMMENDATION_REJECTED: 'You skipped a pick',
  SETTINGS_UPDATED: 'Settings changed',
  SETTINGS_RESET: 'Settings reset',
  GLOBAL_STOP_ON: 'Stop betting turned on',
  GLOBAL_STOP_OFF: 'Stop betting turned off',
  DEMO_DATA_RESET: 'Demo data cleared',
  DEMO_SEED_COMPLETED: 'Demo data created',
  AI_LIMITS_CHANGED: 'AI question limits changed',
};

/**
 * Who did it. The API sends "You" for the signed-in person and internal ids for the rest
 * ("execution", "paper-settlement", "admin:<id>"); these are the words people see.
 */
const ACTOR_TEXT: Record<string, string> = {
  system: 'Edgeline',
  execution: 'Edgeline',
  reconciliation: 'Edgeline',
  paper: 'Paper wallet',
  'paper-settlement': 'Result check',
};

/** "SOME_CODE" becomes "Some code". Used only for codes we do not know yet, so the raw code never shows. */
export function humaniseCode(code: string): string {
  const words = code
    .trim()
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .toLowerCase();
  if (!words) return 'Something happened';
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function auditActionText(code: string): string {
  return AUDIT_ACTION_TEXT[code] ?? humaniseCode(code);
}

export function auditActorText(actor: string): string {
  const key = actor.trim();
  if (key === 'You') return 'You';
  if (key.startsWith('admin:')) return 'The administrator';
  return ACTOR_TEXT[key.toLowerCase()] ?? humaniseCode(key);
}

const REASON_TEXT: Record<string, string> = {
  PRICE_TOO_LOW: 'price too low',
  DO_NOT_TRUST_LINEUP: "don't trust the lineup",
  TOO_RISKY: 'too risky',
  ALREADY_BET: 'already bet on it',
  OTHER: 'other reason',
};

/** Bet states, as the backend writes them in place of a reason. */
const STATE_CODE = /^[A-Z][A-Z_]+$/;

/** The button names, written as the buttons show them. The backend writes them in capitals. */
const BUTTON_TEXT: [RegExp, string][] = [
  [/\bACCEPT BET\b/g, 'Accept bet'],
  [/\bDON'T BET\b/g, "Don't bet"],
];

/**
 * The sentence under the title, or '' when there is nothing to add. A bare state code is what the
 * backend writes when a step had no reason, and the title already names that step, so it adds nothing.
 * Reason codes in brackets become words, and button names read as they do on the buttons.
 */
export function auditDetailText(detail: string): string {
  const trimmed = detail.trim();
  if (trimmed === 'SUBMISSION_UNKNOWN') return UNSURE_TEXT.explain;
  if (STATE_CODE.test(trimmed)) return '';
  let text = trimmed.replace(/\(([A-Z][A-Z_]+)\)/g, (_m, code: string) => `(${REASON_TEXT[code] ?? humaniseCode(code).toLowerCase()})`);
  for (const [pattern, words] of BUTTON_TEXT) text = text.replace(pattern, words);
  return text;
}

/** Later steps of a bet come later in time. Used only to order events that share the same second. */
const SEQUENCE = [
  'DEMO_DATA_RESET',
  'DEMO_SEED_COMPLETED',
  'SETTINGS_UPDATED',
  'SETTINGS_RESET',
  'GLOBAL_STOP_ON',
  'GLOBAL_STOP_OFF',
  'RECOMMENDATION_REJECTED',
  'ACCEPT_BLOCKED',
  'ACCEPT_NEEDS_REAPPROVAL',
  'BET_INTENT_CREATED',
  'BET_CREATED',
  'BET_AWAITING_USER',
  'BET_ACCEPTED_BY_USER',
  'BET_REVALIDATING',
  'BET_SUBMISSION_PENDING',
  'BET_SUBMISSION_UNKNOWN',
  'BET_BOOKMAKER_REJECTED',
  'BET_BOOKMAKER_ACCEPTED',
  'BET_FAILED',
  'BET_SETTLED',
  'BET_VOIDED',
];

function rank(action: string): number {
  const i = SEQUENCE.indexOf(action);
  return i === -1 ? -1 : i;
}

/**
 * Newest first. The API sends no event number, so events with the same time are ordered by how far the
 * bet had got (a placed bet is newer than one waiting for your OK). Anything else keeps the order the API sent.
 */
export function sortAuditNewestFirst<T extends { atUtc: string; action: string }>(events: readonly T[]): T[] {
  return events
    .map((e, i) => ({ e, i }))
    .sort((a, b) => {
      const t = Date.parse(b.e.atUtc) - Date.parse(a.e.atUtc);
      if (t !== 0 && !Number.isNaN(t)) return t;
      const r = rank(b.e.action) - rank(a.e.action);
      if (r !== 0) return r;
      return a.i - b.i;
    })
    .map((x) => x.e);
}
