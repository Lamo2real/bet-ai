import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Download } from 'lucide-react';
import { useOptionalToast } from '../../components/ui/Toast';
import { Tooltip } from '../../components/ui/Tooltip';
import { useMediaQuery } from '../../app/useMediaQuery';
import { detectDownloadContext, shouldShowDownload, useDownloaded } from './directDownload';

/** What to do after the file arrives, per system. The apps are not signed yet (apps/desktop/README.md). */
const AFTER: Record<'mac' | 'windows' | 'linux', string> = {
  mac: 'The first time, macOS asks you to allow it in Privacy & Security.',
  windows: 'If Windows says it protected your PC, choose More info, then Run anyway.',
  linux: 'Make the file executable, then open it.',
};

/**
 * The top bar keeps room for a two-word page title: the full "Download for Mac" pill only from 1360 px
 * (the bar is then about 1 000 px wide). Below that, on the tablet rail and on narrow desktops, the
 * button is a 44 px round icon with the same name and a tooltip.
 */
export const WIDE_DOWNLOAD_QUERY = '(min-width: 1360px)';

/**
 * "Download for Mac" (or Windows, or Linux) in the top bar, tablet and desktop only. One click starts
 * the download from the public release; the button then goes away in this browser for good, and a
 * short message says what happens next. Get the app keeps every download for later.
 */
export function DownloadAppButton() {
  const [ctx] = useState(() => detectDownloadContext());
  const [downloaded, markDownloaded] = useDownloaded();
  const wide = useMediaQuery(WIDE_DOWNLOAD_QUERY);
  const toastApi = useOptionalToast();
  const navigate = useNavigate();
  const { download } = ctx;
  if (!download || !shouldShowDownload({ ...ctx, downloaded })) return null;

  const name = `Download for ${download.name}`;
  const link = (
    <a
      className={['dl-app', wide ? 'dl-app--wide' : 'dl-app--compact'].join(' ')}
      href={download.url}
      download={download.fileName}
      data-file={download.fileName}
      onClick={(e) => {
        // The browser follows the link after this handler, so the download still starts once the
        // button is gone. Keyboard focus moves to the next control in the bar instead of being lost.
        const bar = e.currentTarget.closest('.topbar__status');
        const hadFocus = document.activeElement === e.currentTarget;
        markDownloaded();
        if (hadFocus && bar) {
          setTimeout(() => {
            if (document.activeElement && document.activeElement !== document.body) return;
            bar.querySelector<HTMLElement>('.palette-trigger, .notif__button')?.focus();
          }, 0);
        }
        toastApi?.toast({
          tone: 'info',
          statusLabel: 'Downloading',
          title: `Downloading bet-ai for ${download.name}. Open the file to install.`,
          description: AFTER[download.system],
          action: { label: 'Install steps', onClick: () => navigate('/get-app') },
          duration: 12_000,
        });
      }}
    >
      <Download aria-hidden="true" />
      <span className={wide ? 'dl-app__label' : 'visually-hidden'}>{name}</span>
    </a>
  );
  return wide ? link : <Tooltip content={`Download the bet-ai app for ${download.name}`} className="dl-app-tip">{link}</Tooltip>;
}
