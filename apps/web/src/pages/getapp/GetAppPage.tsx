import { useMemo, useState, type ReactNode } from 'react';
import { Download, ExternalLink, Monitor, Smartphone } from 'lucide-react';
import { LiquidGlass } from '../../components/glass/LiquidGlass';
import { BandSection } from '../../components/features/common/BandSection';
import { PageStack } from '../../components/features/common/Page';
import { useTimeZone } from '../../components/features/common/hooks';
import { Button } from '../../components/ui/Button';
import { Disclosure } from '../../components/ui/Disclosure';
import { promptInstall, useInstallPrompt } from '../../lib/installPrompt';
import { detectBrowser, detectPlatform, isMobile, runningAs, type Browser, type Platform } from './platform';
import { FILE_NAMES, RELEASE_PAGE, formatSize, useDesktopRelease, type DesktopRelease, type FileKey } from './release';
import './getapp.css';

/**
 * Whether the published apps are signed. Today the repository has no Apple Developer ID and no Windows
 * certificate, so they are not (apps/desktop/README.md). Set to true when desktop.yml signs them.
 */
const SIGNED = { mac: false, windows: false } as const;

const SYSTEM_NAME: Record<Platform, string> = {
  mac: 'Mac',
  windows: 'Windows',
  linux: 'Linux',
  iphone: 'iPhone',
  ipad: 'iPad',
  android: 'Android',
  chromeos: 'Chromebook',
  unknown: 'this device',
};

interface DownloadDef {
  key: FileKey;
  label: string;
  hint: string;
}

const DOWNLOADS: Record<'mac' | 'windows' | 'linux', DownloadDef[]> = {
  mac: [{ key: 'mac-dmg', label: 'Download for Mac', hint: 'For Apple Silicon and Intel Macs, macOS 11 or newer.' }],
  windows: [
    { key: 'windows-exe', label: 'Download for Windows', hint: 'Installer for Windows 10 and 11.' },
    { key: 'windows-msi', label: 'Windows MSI', hint: 'For computers your workplace manages.' },
  ],
  linux: [
    { key: 'linux-appimage', label: 'Download AppImage', hint: 'Runs on most Linux systems. Make it executable, then open it.' },
    { key: 'linux-deb', label: 'Download .deb', hint: 'For Debian and Ubuntu.' },
  ],
};

/** A download link when the file is published; "Coming soon" with no link when it is not. */
function DownloadButton({
  def,
  release,
  primary,
}: {
  def: DownloadDef;
  release: DesktopRelease | undefined;
  primary: boolean;
}) {
  const file = release?.files[def.key];
  const size = file ? formatSize(file.sizeBytes) : null;
  if (!release) {
    return (
      <div className="getapp-dl">
        <span className="getapp-dl__pending" aria-hidden="true">
          {def.label}
        </span>
      </div>
    );
  }
  if (!release.reachable) {
    return (
      <div className="getapp-dl">
        <a className={['btn', primary ? 'btn--primary' : 'btn--secondary', 'btn--md'].join(' ')} href={RELEASE_PAGE} target="_blank" rel="noopener noreferrer">
          <span className="btn__icon">
            <ExternalLink aria-hidden="true" />
          </span>
          <span className="btn__label">{`${def.label} on GitHub`}</span>
        </a>
        <p className="getapp-dl__hint">{def.hint}</p>
      </div>
    );
  }
  if (!file) {
    return (
      <div className="getapp-dl">
        <p className="getapp-dl__soon">
          <span className="getapp-dl__soon-label">{def.label.replace(/^Download /, '')}</span>
          <span className="getapp-dl__soon-tag">Coming soon</span>
        </p>
        <p className="getapp-dl__hint">{def.hint}</p>
      </div>
    );
  }
  return (
    <div className="getapp-dl">
      <a
        className={['btn', primary ? 'btn--primary' : 'btn--secondary', primary ? 'btn--lg' : 'btn--md'].join(' ')}
        href={file.url}
        download={file.name}
        data-file={FILE_NAMES[def.key]}
      >
        <span className="btn__icon">
          <Download aria-hidden="true" />
        </span>
        <span className="btn__label">{def.label}</span>
      </a>
      <p className="getapp-dl__hint">
        {def.hint}
        {size ? ` ${size}.` : ''}
      </p>
    </div>
  );
}

function FirstOpenSteps({ system }: { system: 'mac' | 'windows' }) {
  if (system === 'mac') {
    return SIGNED.mac ? null : (
      <div className="getapp-note">
        <p className="getapp-note__title">The first time you open it on a Mac</p>
        <p>The app is not signed by Apple yet, so macOS stops it the first time. This is expected.</p>
        <ol className="getapp-steps">
          <li>Open the downloaded file and drag bet-ai to Applications.</li>
          <li>Open bet-ai. macOS says it cannot check it. Choose Done.</li>
          <li>Open System Settings, then Privacy &amp; Security. Scroll down and choose Open Anyway next to bet-ai.</li>
          <li>Choose Open, and confirm with your password or Touch ID. After that it opens normally.</li>
        </ol>
      </div>
    );
  }
  return SIGNED.windows ? null : (
    <div className="getapp-note">
      <p className="getapp-note__title">The first time you open it on Windows</p>
      <p>The app is not signed yet, so Windows SmartScreen may warn you. This is expected.</p>
      <ol className="getapp-steps">
        <li>Open the downloaded installer.</li>
        <li>If you see Windows protected your PC, choose More info.</li>
        <li>Choose Run anyway. After that it opens normally.</li>
      </ol>
    </div>
  );
}

function HomeScreenSteps({ platform, browser }: { platform: Platform; browser: Browser }) {
  if (platform === 'android') {
    return (
      <ol className="getapp-steps">
        <li>Open bet-ai in Chrome.</li>
        <li>Tap the menu (three dots) at the top right.</li>
        <li>Tap Add to Home screen, or Install app, then Install.</li>
      </ol>
    );
  }
  return (
    <ol className="getapp-steps">
      <li>{browser === 'safari' ? 'Keep bet-ai open here in Safari.' : 'Open bet-ai in Safari.'}</li>
      <li>Tap Share (the square with an arrow pointing up).</li>
      <li>Tap Add to Home Screen. You may need to scroll the list or tap More first.</li>
      <li>Tap Add. bet-ai now opens from its icon, in its own window.</li>
    </ol>
  );
}

function BrowserInstall({ platform, browser }: { platform: Platform; browser: Browser }) {
  const state = useInstallPrompt();
  const [declined, setDeclined] = useState(false);
  if (state === 'installed') return <p className="getapp-done">bet-ai is installed. Find it with your other apps.</p>;
  if (state === 'available') {
    return (
      <div className="getapp-browser">
        <p>Your browser can install bet-ai as an app in one step. It opens in its own window and updates by itself.</p>
        <Button
          variant="secondary"
          onClick={() => {
            void promptInstall().then((ok) => setDeclined(!ok));
          }}
        >
          Install from your browser
        </Button>
        {declined ? <p className="getapp-dl__hint">Not installed. You can try again later from the install icon in the address bar.</p> : null}
      </div>
    );
  }
  if (browser === 'safari' && platform === 'mac') {
    return (
      <ol className="getapp-steps">
        <li>In the menu bar, choose File, then Add to Dock.</li>
        <li>Choose Add. bet-ai now opens from the Dock, in its own window.</li>
      </ol>
    );
  }
  if (browser === 'chromium') {
    return (
      <ol className="getapp-steps">
        <li>Look for the install icon at the right of the address bar (a screen with an arrow).</li>
        <li>Choose Install. In Edge it can also be under the menu, Apps, Install bet-ai.</li>
      </ol>
    );
  }
  return <p>This browser cannot install web apps. Use the download for your computer, or open bet-ai in Chrome, Edge or Safari.</p>;
}

/** Android Chrome can also install in one tap. Shown only when the browser offers it. */
function OneTapInstall() {
  const state = useInstallPrompt();
  if (state !== 'available') return null;
  return (
    <Button variant="secondary" onClick={() => void promptInstall()}>
      Install in one tap
    </Button>
  );
}

function SystemBlock({ system, release, primary }: { system: 'mac' | 'windows' | 'linux'; release: DesktopRelease | undefined; primary: boolean }) {
  return (
    <div className="getapp-system__downloads">
      {DOWNLOADS[system].map((d, i) => (
        <DownloadButton key={d.key} def={d} release={release} primary={primary && i === 0} />
      ))}
    </div>
  );
}

function Updated({ release }: { release: DesktopRelease | undefined }) {
  const timeZone = useTimeZone();
  if (!release?.publishedAt) return null;
  const date = new Date(release.publishedAt);
  if (Number.isNaN(date.getTime())) return null;
  const opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'long', year: 'numeric' };
  let text: string;
  try {
    text = new Intl.DateTimeFormat('en-GB', { ...opts, timeZone }).format(date);
  } catch {
    text = new Intl.DateTimeFormat('en-GB', opts).format(date);
  }
  return <p className="getapp-updated">Last updated {text}.</p>;
}

function Panel({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <LiquidGlass variant="card" className={['f-panel', className ?? ''].join(' ')}>
      {children}
    </LiquidGlass>
  );
}

export default function GetAppPage() {
  const { platform, browser, mode } = useMemo(
    () => ({ platform: detectPlatform(navigator), browser: detectBrowser(navigator), mode: runningAs() }),
    [],
  );
  const { data: release } = useDesktopRelease();
  const mobile = isMobile(platform);
  const desktopSystem = platform === 'mac' || platform === 'windows' || platform === 'linux' ? platform : null;
  const others = (['mac', 'windows', 'linux'] as const).filter((s) => s !== desktopSystem);

  return (
    <PageStack className="getapp">
      <p className="getapp-intro">
        The same bet-ai, in its own window with its own icon. Same account, same picks, same limits. It needs an internet connection, so prices and bets are never out of date.
      </p>

      <BandSection id="this-device" title={mobile ? `bet-ai on your ${SYSTEM_NAME[platform]}` : desktopSystem ? `bet-ai for ${SYSTEM_NAME[platform]}` : 'bet-ai on this device'}>
        <Panel className="getapp-primary">
          <div data-whatsnew="get-app" className="getapp-primary__inner">
            {mode === 'desktop-app' ? (
              <p className="getapp-done">
                You are already using the bet-ai app{window.__BETAI_DESKTOP__?.version ? `, version ${window.__BETAI_DESKTOP__.version}` : ''}.
              </p>
            ) : mode === 'installed' ? (
              <p className="getapp-done">bet-ai is installed on this device. You are using it now.</p>
            ) : mobile ? (
              <>
                <p className="getapp-lead">
                  <Smartphone aria-hidden="true" className="getapp-lead__icon" />
                  There is no store app. Add bet-ai to your Home Screen instead: it opens from its own icon, full screen.
                </p>
                <HomeScreenSteps platform={platform} browser={browser} />
                <OneTapInstall />
              </>
            ) : desktopSystem ? (
              <>
                <p className="getapp-lead">
                  <Monitor aria-hidden="true" className="getapp-lead__icon" />
                  {desktopSystem === 'mac'
                    ? 'A small app for your Mac. It opens bet-ai in its own window, with its icon in the Dock.'
                    : desktopSystem === 'windows'
                      ? 'A small app for Windows. It opens bet-ai in its own window, with its icon on the taskbar.'
                      : 'A small app for Linux. It opens bet-ai in its own window.'}
                </p>
                <SystemBlock system={desktopSystem} release={release} primary />
                {release && !release.reachable ? (
                  <p className="getapp-dl__hint">We could not check which downloads are ready, so these links open the download page on GitHub.</p>
                ) : null}
                <Updated release={release} />
                {desktopSystem !== 'linux' ? <FirstOpenSteps system={desktopSystem} /> : null}
              </>
            ) : (
              <p className="getapp-lead">There is no download for {SYSTEM_NAME[platform]}. Install bet-ai from your browser instead (below).</p>
            )}
            {!release ? (
              <span className="visually-hidden" role="status">
                Checking which downloads are ready.
              </span>
            ) : null}
          </div>
        </Panel>
      </BandSection>

      {mode === 'browser' && !mobile ? (
        <BandSection
          id="browser"
          title="Install from your browser"
          description="No download needed. Works in Chrome and Edge on any computer, and in Safari on a Mac."
        >
          <Panel>
            <BrowserInstall platform={platform} browser={browser} />
          </Panel>
        </BandSection>
      ) : null}

      <BandSection id="other" title="Other systems">
        <Panel className="getapp-others">
          {others.map((s) => (
            <Disclosure key={s} summary={SYSTEM_NAME[s]}>
              <SystemBlock system={s} release={release} primary={false} />
              {s !== 'linux' ? <FirstOpenSteps system={s} /> : null}
            </Disclosure>
          ))}
          {platform !== 'iphone' && platform !== 'ipad' ? (
            <Disclosure summary="iPhone and iPad">
              <p>There is no App Store app. Add bet-ai to your Home Screen:</p>
              <HomeScreenSteps platform="iphone" browser="other" />
            </Disclosure>
          ) : null}
          {platform !== 'android' ? (
            <Disclosure summary="Android">
              <p>There is no Play Store app. Add bet-ai to your Home screen:</p>
              <HomeScreenSteps platform="android" browser="chromium" />
            </Disclosure>
          ) : null}
          <p className="getapp-foot">
            All files, with checksums, are on the{' '}
            <a href={RELEASE_PAGE} target="_blank" rel="noopener noreferrer" className="getapp-link">
              GitHub download page
            </a>
            . Practice (paper) mode only, not financial advice.
          </p>
        </Panel>
      </BandSection>
    </PageStack>
  );
}
