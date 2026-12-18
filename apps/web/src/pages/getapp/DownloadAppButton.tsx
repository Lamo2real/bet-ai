import { useState, type MouseEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Download } from 'lucide-react';
import { useOptionalToast } from '../../components/ui/Toast';
import { Tooltip } from '../../components/ui/Tooltip';
import { useMediaQuery } from '../../app/useMediaQuery';
import { useTopBarDownload } from './directDownload';

/** What to do after the file arrives, per system. The apps are not signed yet (apps/desktop/README.md). */
const AFTER: Record<'mac' | 'windows' | 'linux', string> = {
  mac: 'The first time, macOS asks you to allow it in Privacy & Security.',
  windows: 'If Windows says it protected your PC, choose More info, then Run anyway.',
  linux: 'Make the file executable, then open it.',
};

/**
 * The top bar keeps room for a two-word page title. From 1360 px (a bar of about 1 000 px) the pill
 * says "Download for Mac"; from 1024 px it says "Download" (the system name is still read out); below
 * that, on the narrow tablet rail, it is a 44 px round icon with the same name and a tooltip.
 */
export const WIDE_DOWNLOAD_QUERY = '(min-width: 1360px)';
export const MEDIUM_DOWNLOAD_QUERY = '(min-width: 1024px)';

/**
 * "Download for Mac" (or Windows, or Linux) in the top bar, tablet and desktop only. One click starts
 * the download from the public release; the button then goes away in this browser for good, and a
 * short message says what happens next. Get the app keeps every download for later. When the release
 * can be read and the file is not in it, the button does not show at all.
 */
export function DownloadAppButton() {
  const { download, markDownloaded } = useTopBarDownload();
  const wide = useMediaQuery(WIDE_DOWNLOAD_QUERY);
  const medium = useMediaQuery(MEDIUM_DOWNLOAD_QUERY);
  const toastApi = useOptionalToast();
  const navigate = useNavigate();
  // After a mouse click the button's place is kept (empty) until the pointer leaves it, so the chips
  // do not slide under the pointer and pop their tooltips open.
  const [holdSpace, setHoldSpace] = useState<number | null>(null);
  const size = wide ? 'wide' : medium ? 'medium' : 'compact';

  if (!download) {
    return holdSpace !== null ? (
      <span
        className="dl-app dl-app--gone"
        style={{ inlineSize: holdSpace }}
        aria-hidden="true"
        onPointerLeave={() => setHoldSpace(null)}
      />
    ) : null;
  }

  const name = `Download for ${download.name}`;
  const done = (e: MouseEvent<HTMLAnchorElement>, byMouse: boolean) => {
    // The browser follows the link after this handler, so the download still starts once the button
    // is gone. Keyboard focus moves to the next control in the bar instead of being lost.
    const bar = e.currentTarget.closest('.topbar__status');
    const hadFocus = document.activeElement === e.currentTarget;
    if (byMouse) setHoldSpace(e.currentTarget.getBoundingClientRect().width);
    markDownloaded();
    if (hadFocus && bar) {
      setTimeout(() => {
        if (document.activeElement && document.activeElement !== document.body) return;
        bar.querySelector<HTMLElement>('.palette-trigger, .notif__button')?.focus();
      }, 0);
    }
    toastApi?.toast({
      tone: 'info',
      statusLabel: 'Download started',
      title: 'Open the file to install Edgeline.',
      description: AFTER[download.system],
      action: { label: 'Install steps', onClick: () => navigate('/get-app') },
      duration: 12_000,
    });
  };
  const link = (
    <a
      className={`dl-app dl-app--${size}`}
      href={download.url}
      download={download.fileName}
      data-file={download.fileName}
      data-whatsnew="download-button"
      // e.detail is 0 for Enter on the keyboard.
      onClick={(e) => done(e, e.detail > 0)}
      // A middle click opens the file in a new tab, which downloads it too.
      onAuxClick={(e) => {
        if (e.button === 1) done(e, true);
      }}
    >
      <Download aria-hidden="true" />
      {size === 'wide' ? (
        <span className="dl-app__label">{name}</span>
      ) : size === 'medium' ? (
        <span className="dl-app__label">
          Download{' '}
          <span className="visually-hidden">for {download.name}</span>
        </span>
      ) : (
        <span className="visually-hidden">{name}</span>
      )}
    </a>
  );
  return size === 'wide' ? link : <Tooltip content={`Download the Edgeline app for ${download.name}`} className="dl-app-tip">{link}</Tooltip>;
}
