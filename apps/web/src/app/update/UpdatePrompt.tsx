import { useId, useRef, type KeyboardEvent } from 'react';
import { useIsMutating, useQueryClient } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { LiquidGlass } from '../../components/glass/LiquidGlass';
import { Button } from '../../components/ui/Button';
import { Portal } from '../../components/ui/overlay';
import { useModalOpen, useUpdateCheck } from './useUpdateCheck';
import { BUILD_ID, UPDATE_CHECK_ENABLED } from './version';
import './update.css';

export interface UpdatePromptProps {
  currentId?: string;
  enabled?: boolean;
  intervalMs?: number;
  fetchBuildId?: () => Promise<string | null>;
  /** Loads the new version. Defaults to a full page reload (index.html is served no-cache). */
  onReload?: () => void;
}

function reloadPage() {
  window.location.reload();
}

/**
 * "A new version is ready" with Update now and Later, shown when a new build was deployed while
 * the app is open. Non-modal: it never takes focus from what the person is doing. It waits while
 * any modal is open (the ACCEPT BET sheet, a confirmation, the More sheet) and while any request
 * that changes data (accept, skip, a settings save) is still running, so a reload can never cut
 * one off. Escape inside it means Later.
 */
export function UpdatePrompt({
  currentId = BUILD_ID,
  enabled = UPDATE_CHECK_ENABLED,
  intervalMs,
  fetchBuildId,
  onReload = reloadPage,
}: UpdatePromptProps) {
  const { newId, later } = useUpdateCheck({ currentId, enabled, intervalMs, fetchBuildId });
  const modalOpen = useModalOpen(newId !== null);
  const saving = useIsMutating() > 0;
  const queryClient = useQueryClient();
  const ref = useRef<HTMLElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const descId = useId();
  const visible = newId !== null && !modalOpen && !saving;

  const giveFocusBack = () => {
    if (!ref.current?.contains(document.activeElement)) return;
    const target = returnTo.current && document.contains(returnTo.current) ? returnTo.current : document.getElementById('main');
    target?.focus();
  };

  const onLater = () => {
    giveFocusBack();
    later();
  };

  const onUpdate = () => {
    // Checked again at the click: never reload over a request that is still on its way.
    if (queryClient.isMutating() > 0) return;
    onReload();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onLater();
    }
  };

  return (
    <Portal>
      <div className="update-region" aria-live="polite">
        {visible ? (
          <LiquidGlass
            ref={ref}
            variant="card"
            tint="strong"
            className="update-prompt"
            role="dialog"
            aria-modal="false"
            aria-labelledby={titleId}
            aria-describedby={descId}
            data-build={newId}
            onKeyDown={onKeyDown}
            onFocus={(e) => {
              const from = e.relatedTarget;
              if (from instanceof HTMLElement && !ref.current?.contains(from)) returnTo.current = from;
            }}
          >
            <span className="update-prompt__icon" aria-hidden="true">
              <RefreshCw />
            </span>
            <div className="update-prompt__body">
              <p id={titleId} className="update-prompt__title">
                A new version is ready
              </p>
              <p id={descId} className="update-prompt__desc">
                Update now to start using it. The page reloads, which takes a moment.
              </p>
            </div>
            <div className="update-prompt__actions">
              <Button variant="secondary" onClick={onLater}>
                Later
              </Button>
              <Button variant="primary" onClick={onUpdate}>
                Update now
              </Button>
            </div>
          </LiquidGlass>
        ) : null}
      </div>
    </Portal>
  );
}
