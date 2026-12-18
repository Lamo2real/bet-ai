import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { MonitorDown, RefreshCw, Smartphone, X } from 'lucide-react';
import { detectPlatform, isMobile, runningAs } from './platform';
import { isNewerVersion, useDesktopRelease } from './release';
import { useDownloaded, useTopBarDownload } from './directDownload';
import { useMediaQuery } from '../../app/useMediaQuery';
import { PHONE_QUERY } from '../../app/breakpoints';
import './getapp.css';

const DISMISS_KEY = 'betai.getAppPrompt.dismissed';
const UPDATE_DISMISS_KEY = 'betai.appUpdatePrompt.dismissed';

function read(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    globalThis.localStorage?.setItem(key, value);
  } catch {
    // Storage blocked: it hides for this visit only.
  }
}

function Tip({ icon, children, onClose }: { icon: ReactNode; children: ReactNode; onClose: () => void }) {
  return (
    <aside className="getapp-prompt" aria-label="Get the app">
      {icon}
      <p className="getapp-prompt__text">{children}</p>
      <button type="button" className="getapp-prompt__close" aria-label="Hide this tip" onClick={onClose}>
        <X aria-hidden="true" />
      </button>
    </aside>
  );
}

/**
 * In the desktop app, once a newer version is published: one quiet line saying so. Hidden for that
 * version once closed. Asks GitHub for the release only inside the desktop app.
 */
function AppUpdatePrompt() {
  const current = window.__BETAI_DESKTOP__?.version;
  const { data: release } = useDesktopRelease();
  const [closedFor, setClosedFor] = useState(() => read(UPDATE_DISMISS_KEY));
  const latest = release?.version ?? null;
  if (!latest || !isNewerVersion(latest, current) || closedFor === latest) return null;
  return (
    <Tip
      icon={<RefreshCw className="getapp-prompt__icon" aria-hidden="true" />}
      onClose={() => {
        write(UPDATE_DISMISS_KEY, latest);
        setClosedFor(latest);
      }}
    >
      A new version of the Edgeline app is available. <Link to="/get-app">Get version {latest}</Link>
    </Tip>
  );
}

/**
 * One quiet line on Home that points to Get the app. In a browser tab it suggests the app; in the
 * desktop app it says when a newer version is out; in an installed web app it shows nothing. Gone
 * for good once closed on this device, or once the desktop app was downloaded from this browser. On a
 * computer it also stays away while the top bar offers the download, so there is one prompt, not two.
 */
export function GetAppPrompt() {
  const [mode] = useState(() => runningAs());
  const [hidden, setHidden] = useState(() => read(DISMISS_KEY) === '1');
  const [downloaded] = useDownloaded();
  const { download: inTopBar } = useTopBarDownload();
  // The top bar has no download in the phone layout (a narrow window), so the tip stays there.
  const phoneLayout = useMediaQuery(PHONE_QUERY);
  if (mode === 'desktop-app') return <AppUpdatePrompt />;
  if (hidden || mode !== 'browser') return null;
  const platform = detectPlatform(navigator);
  const mobile = isMobile(platform);
  // The desktop app was already downloaded from this browser: nothing left to suggest on a computer.
  if (downloaded && !mobile) return null;
  if (inTopBar && !mobile && !phoneLayout) return null;
  const text =
    platform === 'mac'
      ? 'Use Edgeline in its own window on your Mac.'
      : platform === 'windows'
        ? 'Use Edgeline in its own window on Windows.'
        : mobile
          ? 'Add Edgeline to your Home Screen.'
          : 'Use Edgeline in its own window.';
  const Icon = mobile ? Smartphone : MonitorDown;
  return (
    <Tip
      icon={<Icon className="getapp-prompt__icon" aria-hidden="true" />}
      onClose={() => {
        write(DISMISS_KEY, '1');
        setHidden(true);
      }}
    >
      {text} <Link to="/get-app">Get the app</Link>
    </Tip>
  );
}
