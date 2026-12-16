import { useState } from 'react';
import { Link } from 'react-router-dom';
import { MonitorDown, X } from 'lucide-react';
import { detectPlatform, isMobile, runningAs } from './platform';
import './getapp.css';

const DISMISS_KEY = 'betai.getAppPrompt.dismissed';

function wasDismissed(): boolean {
  try {
    return globalThis.localStorage?.getItem(DISMISS_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * One quiet line on Home that points to Get the app. Only in a browser tab (not in the desktop app or an
 * installed web app), and gone for good once closed on this device.
 */
export function GetAppPrompt() {
  const [hidden, setHidden] = useState(() => wasDismissed() || runningAs() !== 'browser');
  if (hidden) return null;
  const platform = detectPlatform(navigator);
  const text =
    platform === 'mac'
      ? 'Use bet-ai in its own window on your Mac.'
      : platform === 'windows'
        ? 'Use bet-ai in its own window on Windows.'
        : isMobile(platform)
          ? 'Add bet-ai to your Home Screen.'
          : 'Use bet-ai in its own window.';
  return (
    <aside className="getapp-prompt" aria-label="Get the app">
      <MonitorDown className="getapp-prompt__icon" aria-hidden="true" />
      <p className="getapp-prompt__text">
        {text} <Link to="/get-app">Get the app</Link>
      </p>
      <button
        type="button"
        className="getapp-prompt__close"
        aria-label="Hide this tip"
        onClick={() => {
          try {
            globalThis.localStorage?.setItem(DISMISS_KEY, '1');
          } catch {
            // Storage blocked: it hides for this visit only.
          }
          setHidden(true);
        }}
      >
        <X aria-hidden="true" />
      </button>
    </aside>
  );
}
