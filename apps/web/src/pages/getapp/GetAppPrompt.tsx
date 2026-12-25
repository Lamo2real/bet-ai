import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { MonitorDown, RefreshCw, Smartphone, X } from 'lucide-react';
import { LiquidGlass } from '../../components/glass/LiquidGlass';
import { LinkButton } from '../../components/ui/LinkButton';
import { detectPlatform, isMobile, runningAs } from './platform';
import { isNewerVersion, useDesktopRelease } from './release';
import { useDownloaded, useTopBarDownload } from './directDownload';
import { usePhoneApp } from './phoneApp';
import { useMediaQuery } from '../../app/useMediaQuery';
import { PHONE_QUERY } from '../../app/breakpoints';
import './getapp.css';

const DISMISS_KEY = 'betai.getAppPrompt.dismissed';
const PHONE_DISMISS_KEY = 'bet-ai:phone-card-closed';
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

/** On a phone or tablet: a card that leads to the step-by-step guide. Gone once the app is on the phone. */
function PhoneCard() {
  const has = usePhoneApp();
  const [closed, setClosed] = useState(() => read(PHONE_DISMISS_KEY) === '1');
  if (has || closed) return null;
  return (
    <LiquidGlass as="aside" variant="card" className="f-panel phone-card" aria-label="Get the app">
      <div className="phone-card__head">
        <Smartphone className="getapp-lead__icon" aria-hidden="true" />
        <div className="phone-card__words">
          <p className="phone-card__title">Put Edgeline on your phone</p>
          <p className="phone-card__text">Open it from its own icon, like any other app. We show you each tap.</p>
        </div>
        <button
          type="button"
          className="getapp-prompt__close"
          aria-label="Hide this tip"
          onClick={() => {
            write(PHONE_DISMISS_KEY, '1');
            setClosed(true);
          }}
        >
          <X aria-hidden="true" />
        </button>
      </div>
      <LinkButton to="/get-app" variant="primary" block>
        Show me how
      </LinkButton>
    </LiquidGlass>
  );
}

/**
 * On a phone or tablet: the card above. On a computer: one quiet line on Home that points to Get the app. In a browser tab it suggests the app; in the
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
  if (mode !== 'browser') return null;
  const platform = detectPlatform(navigator);
  if (isMobile(platform)) return <PhoneCard />;
  if (hidden) return null;
  // The desktop app was already downloaded from this browser: nothing left to suggest.
  if (downloaded) return null;
  if (inTopBar && !phoneLayout) return null;
  const text =
    platform === 'mac'
      ? 'Use Edgeline in its own window on your Mac.'
      : platform === 'windows'
        ? 'Use Edgeline in its own window on Windows.'
        : 'Use Edgeline in its own window.';
  return (
    <Tip
      icon={<MonitorDown className="getapp-prompt__icon" aria-hidden="true" />}
      onClose={() => {
        write(DISMISS_KEY, '1');
        setHidden(true);
      }}
    >
      {text} <Link to="/get-app">Get the app</Link>
    </Tip>
  );
}
