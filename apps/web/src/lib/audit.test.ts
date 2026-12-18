/// <reference types="node" />
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { BET_STATE_INFO } from '../components/features/common/labels';
import { AUDIT_ACTION_TEXT, auditActionText, auditActorText, auditDetailText, humaniseCode, sortAuditNewestFirst } from './audit';

const BACKEND_SRC = join(process.cwd(), '..', '..', 'backend', 'src');

function pyFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (name === '__pycache__' || name === 'migrations') return [];
    return statSync(p).isDirectory() ? pyFiles(p) : p.endsWith('.py') ? [p] : [];
  });
}

/** Every audit action the backend can write: literals on `action=` lines, f"BET_{to}" and SEED_DONE_ACTION. */
function backendAuditActions(): Set<string> {
  const found = new Set<string>();
  for (const file of pyFiles(BACKEND_SRC)) {
    const text = readFileSync(file, 'utf8');
    if (!/audit\(|AuditEvent\(/.test(text)) continue;
    for (const line of text.split(/\r?\n/)) {
      if (/^\s*action\s*=/.test(line) && !line.includes('store_true')) {
        if (line.includes('f"BET_{')) for (const s of Object.keys(BET_STATE_INFO)) found.add(`BET_${s}`);
        for (const m of line.matchAll(/"([A-Z][A-Z_]+)"/g)) found.add(m[1]!);
      }
      const seed = /^SEED_DONE_ACTION\s*=\s*"([A-Z_]+)"/.exec(line);
      if (seed) found.add(seed[1]!);
    }
  }
  return found;
}

describe('audit wording', () => {
  const codes = backendAuditActions();

  it('finds the codes the backend writes', () => {
    expect(codes.size).toBeGreaterThanOrEqual(20);
    expect(codes.has('BET_SETTLED')).toBe(true);
    expect(codes.has('RECOMMENDATION_REJECTED')).toBe(true);
    expect(codes.has('GLOBAL_STOP_OFF')).toBe(true);
    expect(codes.has('DEMO_SEED_COMPLETED')).toBe(true);
  });

  it('has plain words for every code the backend can write', () => {
    for (const code of codes) {
      expect(AUDIT_ACTION_TEXT[code], `no plain text for ${code}`).toBeTruthy();
      const text = auditActionText(code);
      expect(text, code).not.toMatch(/[A-Z]_[A-Z]/);
      expect(text, code).not.toBe(code);
    }
  });

  it('never shows a raw code, even for an unknown one', () => {
    expect(auditActionText('SOMETHING_NEW_HAPPENED')).toBe('Something new happened');
    expect(humaniseCode('')).toBe('Something happened');
  });

  it('turns codes inside the detail into words', () => {
    expect(auditDetailText("You chose DON'T BET (TOO_RISKY). No bet was placed.")).toBe(
      "You chose Don't bet (too risky). No bet was placed.",
    );
    expect(auditDetailText('You clicked ACCEPT BET at odds 2.10.')).toBe('You clicked Accept bet at odds 2.10.');
    expect(auditDetailText('You chose DON\'T BET (SOME_NEW_REASON). No bet was placed.')).not.toMatch(/SOME_NEW_REASON/);
    for (const state of Object.keys(BET_STATE_INFO)) expect(auditDetailText(state), state).not.toBe(state);
    expect(auditDetailText('Settings were changed.')).toBe('Settings were changed.');
  });

  it('adds no sentence that only repeats the title, but always explains an unclear answer', () => {
    expect(auditDetailText('ACCEPTED_BY_USER')).toBe('');
    expect(auditDetailText('BOOKMAKER_ACCEPTED')).toBe('');
    expect(auditDetailText('SUBMISSION_UNKNOWN')).toBe("We don't know yet if the bet went through. You can't place it again until we know.");
  });

  it('names who did it in words, never an internal id', () => {
    expect(auditActorText('You')).toBe('You');
    expect(auditActorText('system')).toBe('Edgeline');
    expect(auditActorText('paper')).toBe('Paper wallet');
    expect(auditActorText('paper-settlement')).toBe('Result check');
    expect(auditActorText('some-new-job')).toBe('Some new job');
    expect(auditActorText('execution')).toBe('Edgeline');
    expect(auditActorText('reconciliation')).toBe('Edgeline');
    expect(auditActorText('admin:admin-1')).toBe('The administrator');
  });

  it('orders events with the same time by how far the bet had got, newest first', () => {
    const t = '2026-11-30T10:00:00Z';
    const sorted = sortAuditNewestFirst([
      { atUtc: t, action: 'BET_AWAITING_USER' },
      { atUtc: t, action: 'BET_BOOKMAKER_ACCEPTED' },
      { atUtc: '2026-11-30T09:00:00Z', action: 'BET_SETTLED' },
      { atUtc: '2026-11-30T11:00:00Z', action: 'GLOBAL_STOP_ON' },
      { atUtc: t, action: 'BET_REVALIDATING' },
    ]);
    expect(sorted.map((e) => e.action)).toEqual([
      'GLOBAL_STOP_ON',
      'BET_BOOKMAKER_ACCEPTED',
      'BET_REVALIDATING',
      'BET_AWAITING_USER',
      'BET_SETTLED',
    ]);
  });

  it('keeps the order the API sent for equal times and unknown codes', () => {
    const t = '2026-11-30T10:00:00Z';
    const sorted = sortAuditNewestFirst([
      { atUtc: t, action: 'X_ONE' },
      { atUtc: t, action: 'X_TWO' },
    ]);
    expect(sorted.map((e) => e.action)).toEqual(['X_ONE', 'X_TWO']);
  });
});
