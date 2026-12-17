import { useEffect, useState } from 'react';
import { Ban, CircleCheck } from 'lucide-react';
import type { Recommendation } from '../../../api/types';
import { LiquidGlass } from '../../glass/LiquidGlass';
import { Button } from '../../ui/Button';
import { TimeLeftLine } from '../../ui/TimeLeftLine';
import { useNow } from '../common/hooks';
import { REJECT_REASONS } from '../common/labels';
import { UNDO_WINDOW_MS, setDeclineReason, sendDeclineNow, type PendingDecline } from './declineStore';
import { betTitle } from './recFormat';

/** The undo window in whole seconds, never more than 10 and never below 0. */
function secondsLeft(sendAt: number, nowMs: number): number {
  return Math.min(UNDO_WINDOW_MS / 1000, Math.max(0, Math.ceil((sendAt - nowMs) / 1000)));
}

/** What a pick turns into after DON'T BET: an honest undo line, then the word Skipped. */
export function SkippedRow({ rec, pending, onUndo }: { rec: Recommendation; pending: PendingDecline; onUndo: () => void }) {
  const now = useNow();
  const left = secondsLeft(pending.sendAt, now.getTime());
  // Said once: the status region is filled after it mounts (so it is announced), then only changes
  // when undo closes. The per-second count is aria-hidden.
  const [opening] = useState(() => secondsLeft(pending.sendAt, Date.now()));
  const [spoken, setSpoken] = useState(false);
  useEffect(() => setSpoken(true), []);
  const sentence = pending.sent
    ? 'Undo is no longer possible.'
    : `No bet placed. Undo is open for ${opening} ${opening === 1 ? 'second' : 'seconds'}.`;
  return (
    <LiquidGlass
      as="article"
      variant="card"
      className="rec-skipped"
      aria-label={`Skipped: ${betTitle(rec)}`}
      data-sent={pending.sent ? '' : undefined}
      // "A new version is ready" moves away from a skip that can still be undone (app/update).
      data-skip-pending={pending.sent ? undefined : ''}
    >
      <div className="rec-skipped__main">
        <Ban className="rec-skipped__icon" aria-hidden="true" />
        <p className="rec-skipped__text">
          <strong>{betTitle(rec)}</strong>
          <span className="rec-skipped__state">
            No bet placed.
            {!pending.sent ? (
              <span aria-hidden="true">
                {' '}
                Undo for <span className="rec-skipped__secs figure">{left}</span> s.
              </span>
            ) : null}
          </span>
        </p>
        <p className="visually-hidden" role="status">
          {spoken ? sentence : ''}
        </p>
        {/* One slot: Undo while the window is open, then the word Skipped in the same place. */}
        <div className="rec-skipped__slot">
          {!pending.sent ? (
            <Button variant="secondary" size="sm" onClick={onUndo}>
              Undo
            </Button>
          ) : (
            <span className="rec-skipped__done">
              <CircleCheck aria-hidden="true" />
              Skipped
            </span>
          )}
        </div>
      </div>
      {!pending.sent ? <TimeLeftLine deadline={pending.sendAt} windowMs={UNDO_WINDOW_MS} className="rec-skipped__line" /> : null}
      {!pending.sent ? (
        <fieldset className="rec-reasons">
          <legend className="rec-reasons__legend">Why? (optional, helps the picks get better)</legend>
          <div className="rec-reasons__chips">
            {REJECT_REASONS.map((r) => {
              const on = pending.reason === r.value;
              return (
                <button
                  key={r.value}
                  type="button"
                  className={['rec-reason', on ? 'is-on' : ''].join(' ')}
                  aria-pressed={on}
                  onClick={() => setDeclineReason(rec.id, on ? undefined : r.value)}
                >
                  {on ? <CircleCheck aria-hidden="true" /> : null}
                  {r.label}
                </button>
              );
            })}
          </div>
          {pending.reason ? (
            <Button variant="ghost" size="sm" onClick={() => sendDeclineNow(rec.id)}>
              Send now
            </Button>
          ) : null}
        </fieldset>
      ) : null}
    </LiquidGlass>
  );
}
