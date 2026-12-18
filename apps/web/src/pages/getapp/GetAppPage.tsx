import { useMemo, useState, type ReactNode } from 'react';
import { Download, ExternalLink, Monitor, Smartphone } from 'lucide-react';
import { LiquidGlass } from '../../components/glass/LiquidGlass';
import { PageStack, Section } from '../../components/features/common/Page';
import { useTimeZone } from '../../components/features/common/hooks';
import { Button } from '../../components/ui/Button';
import { Disclosure } from '../../components/ui/Disclosure';
import { promptInstall, useInstallPrompt } from '../../lib/installPrompt';
import { detectBrowser, detectPlatform, isIosChrome, isMobile, runningAs, type Browser, type Platform } from './platform';
import {
  FILE_NAMES,
  RELEASE_PAGE,
  formatSize,
  isNewerVersion,
  useDesktopRelease,
  type DesktopRelease,
  type FileKey,
} from './release';
import { DIRECT_DOWNLOADS, markDownloaded, type DirectDownload } from './directDownload';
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
  /** What the file is, in a few words. Shown with "Coming soon" when it is not published yet. */
  name: string;
  hint: string;
}

const DOWNLOADS: Record<'mac' | 'windows' | 'linux', DownloadDef[]> = {
  mac: [
    {
      key: 'mac-dmg',
      label: 'Download for Mac',
      name: 'Mac app (DMG)',
      hint: 'For Apple Silicon and Intel Macs, macOS 11 or newer.',
    },
  ],
  windows: [
    { key: 'windows-exe', label: 'Download for Windows', name: 'Windows installer', hint: 'Installer for Windows 10 and 11. On a Windows on Arm PC it runs through the emulation built into Windows 11.' },
    {
      key: 'windows-msi',
      label: 'Windows installer for workplaces (MSI)',
      name: 'Windows installer for workplaces (MSI)',
      hint: 'For computers your workplace manages.',
    },
  ],
  linux: [
    {
      key: 'linux-appimage',
      label: 'Download AppImage',
      name: 'Linux AppImage',
      hint: 'Runs on most Linux systems with a 64-bit Intel or AMD processor. Make it executable, then open it.',
    },
    { key: 'linux-deb', label: 'Download .deb', name: 'Linux .deb', hint: 'For Debian and Ubuntu, 64-bit Intel or AMD.' },
  ],
};

/** The files with a fixed public link, used when the release's file list cannot be read. */
const DIRECT_BY_KEY: Partial<Record<FileKey, DirectDownload>> = {
  'mac-dmg': DIRECT_DOWNLOADS.mac,
  'windows-exe': DIRECT_DOWNLOADS.windows,
  'linux-appimage': DIRECT_DOWNLOADS.linux,
};

/** For links that open a new tab: said to screen readers, not shown. */
function NewTab() {
  return <span className="visually-hidden"> (opens in a new tab)</span>;
}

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
  // A download from this page counts too: the top bar button goes away. This page keeps its links.
  const onDownload = () => markDownloaded();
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
    // GitHub's file list could not be read (blocked, offline, rate limit). The three main installers
    // have fixed names on a public release, so link to them directly; the others open the release page.
    const direct = DIRECT_BY_KEY[def.key];
    if (direct) {
      return (
        <div className="getapp-dl">
          <a
            className={['btn', primary ? 'btn--primary' : 'btn--secondary', primary ? 'btn--lg' : 'btn--md'].join(' ')}
            href={direct.url}
            download={direct.fileName}
            data-file={direct.fileName}
            onClick={onDownload}
          >
            <span className="btn__icon">
              <Download aria-hidden="true" />
            </span>
            <span className="btn__label">{def.label}</span>
          </a>
          <p className="getapp-dl__hint">{def.hint}</p>
        </div>
      );
    }
    return (
      <div className="getapp-dl">
        <a className={['btn', primary ? 'btn--primary' : 'btn--secondary', 'btn--md'].join(' ')} href={RELEASE_PAGE} target="_blank" rel="noopener noreferrer">
          <span className="btn__icon">
            <ExternalLink aria-hidden="true" />
          </span>
          <span className="btn__label">
            {`${def.label} on GitHub`}
            <NewTab />
          </span>
        </a>
        <p className="getapp-dl__hint">{def.hint}</p>
      </div>
    );
  }
  if (!file) {
    return (
      <div className="getapp-dl">
        <p className="getapp-dl__soon">
          <span className="getapp-dl__soon-label">{def.name}</span>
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
        onClick={onDownload}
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
          <li>Open the downloaded file and drag Edgeline to Applications.</li>
          <li>Open Edgeline. macOS says it cannot check it. Choose Done.</li>
          <li>Open System Settings, then Privacy &amp; Security. Scroll down and choose Open Anyway next to Edgeline.</li>
          <li>Choose Open Anyway, then confirm with your password or Touch ID. After that it opens normally.</li>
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

function HomeScreenSteps({ platform, browser, iosChrome = false }: { platform: Platform; browser: Browser; iosChrome?: boolean }) {
  if (platform === 'android') {
    return (
      <ol className="getapp-steps">
        <li>{browser === 'chromium' ? 'Keep Edgeline open here in Chrome.' : 'Open Edgeline in Chrome.'}</li>
        <li>Tap the menu (three dots) at the top right.</li>
        <li>Tap Add to Home screen, or Install app, then Install.</li>
      </ol>
    );
  }
  if (iosChrome) {
    return (
      <ol className="getapp-steps">
        <li>Tap Share at the top right of Chrome (iOS 16.4 or newer). On an older iOS, open Edgeline in Safari instead.</li>
        <li>Tap Add to Home Screen. You may need to scroll the list or tap More first.</li>
        <li>Tap Add. Edgeline now opens from its icon, in its own window.</li>
      </ol>
    );
  }
  return (
    <ol className="getapp-steps">
      <li>{browser === 'safari' ? 'Keep Edgeline open here in Safari.' : 'Open Edgeline in Safari.'}</li>
      <li>Tap Share (the square with an arrow pointing up).</li>
      <li>Tap Add to Home Screen. You may need to scroll the list or tap More first.</li>
      <li>Tap Add. Edgeline now opens from its icon, in its own window.</li>
    </ol>
  );
}

function BrowserInstall({ platform, browser }: { platform: Platform; browser: Browser }) {
  const state = useInstallPrompt();
  const [declined, setDeclined] = useState(false);
  if (state === 'installed') return <p className="getapp-done">Edgeline is installed. Find it with your other apps.</p>;
  if (state === 'available') {
    return (
      <div className="getapp-browser">
        <p>Your browser can install Edgeline as an app in one step. It opens in its own window and updates by itself.</p>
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
        <li>Choose Add. Edgeline now opens from the Dock, in its own window.</li>
      </ol>
    );
  }
  if (browser === 'chromium') {
    return (
      <ol className="getapp-steps">
        <li>Look for the install icon at the right of the address bar (a screen with an arrow).</li>
        <li>Choose Install. In Edge it can also be under the menu, Apps, Install Edgeline.</li>
      </ol>
    );
  }
  return <p>This browser cannot install web apps. Use the download for your computer, or open Edgeline in Chrome, Edge or Safari.</p>;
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

/** In an installed app older than the newest release: say so, with the download for this computer. */
function AppUpdate({ release, system }: { release: DesktopRelease | undefined; system: 'mac' | 'windows' | 'linux' | null }) {
  const current = window.__BETAI_DESKTOP__?.version;
  if (!release?.version || !isNewerVersion(release.version, current)) return null;
  return (
    <div className="getapp-note" role="status">
      <p className="getapp-note__title">A new version of the app is available</p>
      <p>
        Version {release.version} is out. Download it and install it over this one. Your account and settings stay as they are.
      </p>
      {system ? <SystemBlock system={system} release={release} primary /> : null}
    </div>
  );
}

const BROWSER_INSTALL_TEXT: Record<'mac' | 'other', string> = {
  mac: 'No download needed. Works in Chrome, Edge or Safari.',
  other: 'No download needed. Works in Chrome or Edge.',
};

export default function GetAppPage() {
  const { platform, browser, mode, iosChrome } = useMemo(
    () => ({
      platform: detectPlatform(navigator),
      browser: detectBrowser(navigator),
      mode: runningAs(),
      iosChrome: isIosChrome(navigator),
    }),
    [],
  );
  const { data: release } = useDesktopRelease();
  const mobile = isMobile(platform);
  const desktopSystem = platform === 'mac' || platform === 'windows' || platform === 'linux' ? platform : null;
  const others = (['mac', 'windows', 'linux'] as const).filter((s) => s !== desktopSystem);

  return (
    <PageStack className="getapp">
      <p className="getapp-intro">
        The same Edgeline, in its own window with its own icon. Same account, same picks, same limits. It needs an internet connection and shows the same prices as the website.
      </p>

      <Section id="this-device" title={mobile ? `Edgeline on your ${SYSTEM_NAME[platform]}` : desktopSystem ? `Edgeline for ${SYSTEM_NAME[platform]}` : 'Edgeline on this device'}>
        <Panel className="getapp-primary">
          <div data-whatsnew="get-app" className="getapp-primary__inner">
            {mode === 'desktop-app' ? (
              <>
                <p className="getapp-done">
                  You are already using the Edgeline app{window.__BETAI_DESKTOP__?.version ? `, version ${window.__BETAI_DESKTOP__.version}` : ''}.
                </p>
                <AppUpdate release={release} system={desktopSystem} />
              </>
            ) : mode === 'installed' ? (
              <p className="getapp-done">Edgeline is installed on this device. You are using it now.</p>
            ) : mobile ? (
              <>
                <p className="getapp-lead">
                  <Smartphone aria-hidden="true" className="getapp-lead__icon" />
                  There is no store app. Add Edgeline to your Home Screen instead: it opens from its own icon, full screen.
                </p>
                <HomeScreenSteps platform={platform} browser={browser} iosChrome={iosChrome} />
                <OneTapInstall />
              </>
            ) : desktopSystem ? (
              <>
                <p className="getapp-lead">
                  <Monitor aria-hidden="true" className="getapp-lead__icon" />
                  {desktopSystem === 'mac'
                    ? 'A small app for your Mac. It opens Edgeline in its own window, with its icon in the Dock.'
                    : desktopSystem === 'windows'
                      ? 'A small app for Windows. It opens Edgeline in its own window, with its icon on the taskbar.'
                      : 'A small app for Linux. It opens Edgeline in its own window.'}
                </p>
                <SystemBlock system={desktopSystem} release={release} primary />
                {release && !release.reachable ? (
                  <p className="getapp-dl__hint">
                    {desktopSystem === 'mac'
                      ? 'We could not check GitHub just now, so the size and date are missing. The download still works.'
                      : 'We could not check GitHub just now, so the sizes and date are missing. The first download still works; the other one opens the release page on GitHub.'}
                  </p>
                ) : null}
                <Updated release={release} />
                {desktopSystem !== 'linux' ? <FirstOpenSteps system={desktopSystem} /> : null}
              </>
            ) : (
              <p className="getapp-lead">There is no download for {SYSTEM_NAME[platform]}. Install Edgeline from your browser instead (below).</p>
            )}
            {!release ? (
              <span className="visually-hidden" role="status">
                Checking which downloads are ready.
              </span>
            ) : null}
          </div>
        </Panel>
      </Section>

      {mode === 'browser' && !mobile ? (
        <Section
          id="browser"
          title="Install from your browser"
          description={BROWSER_INSTALL_TEXT[platform === 'mac' ? 'mac' : 'other']}
        >
          <Panel>
            <BrowserInstall platform={platform} browser={browser} />
          </Panel>
        </Section>
      ) : null}

      <Section id="other" title="Other systems">
        <Panel className="getapp-others">
          {others.map((s) => (
            <Disclosure key={s} summary={SYSTEM_NAME[s]}>
              <SystemBlock system={s} release={release} primary={false} />
              {s !== 'linux' ? <FirstOpenSteps system={s} /> : null}
            </Disclosure>
          ))}
          {platform !== 'iphone' && platform !== 'ipad' ? (
            <Disclosure summary="iPhone and iPad">
              <p>There is no App Store app. Add Edgeline to your Home Screen:</p>
              <HomeScreenSteps platform="iphone" browser="other" />
            </Disclosure>
          ) : null}
          {platform !== 'android' ? (
            <Disclosure summary="Android">
              <p>There is no Play Store app. Add Edgeline to your Home screen:</p>
              <HomeScreenSteps platform="android" browser="chromium" />
            </Disclosure>
          ) : null}
          <p className="getapp-foot">
            All files, with checksums, are on the{' '}
            <a href={RELEASE_PAGE} target="_blank" rel="noopener noreferrer" className="getapp-link">
              GitHub download page
              <NewTab />
            </a>
            . Practice (paper) mode only, not financial advice.
          </p>
        </Panel>
      </Section>
    </PageStack>
  );
}
