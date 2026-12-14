import Decimal from 'decimal.js';

export interface DiffChar {
  char: string;
  /** True when this position differs from the previous string (or is new). */
  changed: boolean;
  /** The character that stood here before, when it changed. */
  prev?: string;
}

/**
 * Per-character diff of two display strings, aligned on the right (so "9.50" to "10.50" keeps the
 * decimals still). Pure, and it never parses the strings to numbers.
 */
export function diffDecimalString(prev: string | null | undefined, next: string): DiffChar[] {
  if (prev == null) return Array.from(next, (char) => ({ char, changed: false }));
  const a = Array.from(prev);
  const b = Array.from(next);
  const offset = a.length - b.length;
  return b.map((char, i) => {
    const j = i + offset;
    const before = j >= 0 && j < a.length ? a[j] : undefined;
    if (before === char) return { char, changed: false };
    return before === undefined ? { char, changed: true } : { char, changed: true, prev: before };
  });
}

export type DecimalDirection = 'up' | 'down' | 'same';

function parse(value: string | null | undefined): Decimal | null {
  if (value == null) return null;
  const cleaned = value.trim();
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(cleaned)) return null;
  try {
    return new Decimal(cleaned);
  } catch {
    return null;
  }
}

/** Which way a decimal string moved, decided with Decimal.cmp. Invalid input gives 'same'. */
export function decimalDirection(prev: string | null | undefined, next: string | null | undefined): DecimalDirection {
  const a = parse(prev);
  const b = parse(next);
  if (!a || !b) return 'same';
  const c = b.cmp(a);
  return c > 0 ? 'up' : c < 0 ? 'down' : 'same';
}
