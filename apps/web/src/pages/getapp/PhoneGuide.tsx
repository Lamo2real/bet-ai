import { useState } from 'react';
import {
  Check,
  Compass,
  Copy,
  Ellipsis,
  EllipsisVertical,
  Globe,
  Menu,
  MonitorSmartphone,
  Share,
  Smartphone,
  SquarePlus,
  type LucideIcon,
} from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { promptInstall, useInstallPrompt } from '../../lib/installPrompt';
import { setPhoneApp, usePhoneApp, type GuideKind } from './phoneApp';

interface Step {
  /** The button to look for, drawn the way the phone draws it. */
  icon: LucideIcon;
  /** One tap. */
  title: string;
  /** Where it is, and what to do when it looks different. */
  text: string;
  /** Shows the address with a Copy button. */
  copy?: boolean;
}

const SHARE = 'It is a square with an arrow pointing up';
const ADD_TO_HOME: Step = {
  icon: SquarePlus,
  title: 'Tap Add to Home Screen',
  text: 'Scroll down the list to find it. Not there? Scroll to the very end, tap Edit Actions and add it.',
};
const IOS_ADD: Step = {
  icon: Check,
  title: 'Tap Add',
  text: 'It is at the top right. If you see a switch called Open as Web App, leave it on.',
};
const OPEN_IT: Step = {
  icon: Smartphone,
  title: 'Open Edgeline from its new icon',
  text: 'Go to your Home Screen, tap the Edgeline icon and sign in. From now on, always use the icon.',
};
const ANDROID_OPEN_IT: Step = { ...OPEN_IT, text: 'Find the Edgeline icon on your Home screen or with your other apps, and sign in. From now on, always use the icon.' };

function otherBrowser(name: 'Safari' | 'Chrome', icon: LucideIcon): Step[] {
  return [
    { icon: Copy, title: 'Copy this address', text: `This browser cannot add Edgeline to your phone. ${name} can.`, copy: true },
    { icon, title: `Open ${name}`, text: 'Tap the address bar at the edge of the screen, paste the address and go.' },
    { icon: Ellipsis, title: 'Sign in and open Get the app', text: `On a phone it is under More, the last button at the bottom. The next steps for ${name} are waiting there.` },
  ];
}

const GUIDES: Record<GuideKind, Step[]> = {
  'iphone-safari': [
    { icon: Ellipsis, title: 'Tap the three dots in Safari', text: 'They are next to the address bar, not in the Edgeline menu. Do you see the Share button there instead? Then go to step 2.' },
    { icon: Share, title: 'Tap Share', text: `${SHARE}.` },
    ADD_TO_HOME,
    IOS_ADD,
    OPEN_IT,
  ],
  'ipad-safari': [{ icon: Share, title: 'Tap Share', text: `${SHARE}, in the bar at the top of Safari.` }, ADD_TO_HOME, IOS_ADD, OPEN_IT],
  'ios-chrome': [{ icon: Share, title: 'Tap Share', text: `${SHARE}, to the right of the address bar.` }, ADD_TO_HOME, IOS_ADD, OPEN_IT],
  'ios-other': otherBrowser('Safari', Compass),
  'android-chrome': [
    { icon: EllipsisVertical, title: 'Tap the three dots in Chrome', text: 'They are to the right of the address bar, not in the Edgeline menu.' },
    { icon: SquarePlus, title: 'Tap Add to Home screen', text: 'On some phones it is called Install app, or Install and create shortcut.' },
    { icon: Check, title: 'Tap Install', text: 'Your phone may ask once more. Say yes.' },
    ANDROID_OPEN_IT,
  ],
  'android-samsung': [
    { icon: Menu, title: 'Tap the menu', text: 'It is the three lines at the bottom right.' },
    { icon: SquarePlus, title: 'Tap Add page to, then Home screen', text: 'If you are asked to choose, pick Install.' },
    { icon: Check, title: 'Tap Add', text: 'On some phones it is called Install.' },
    ANDROID_OPEN_IT,
  ],
  'android-firefox': [
    { icon: EllipsisVertical, title: 'Tap the three dots in Firefox', text: 'They are next to the address bar, not in the Edgeline menu.' },
    { icon: SquarePlus, title: 'Tap Install', text: 'In some versions it is called Add app to Home screen.' },
    { icon: Check, title: 'Tap Add', text: 'In some versions it is called Add automatically.' },
    ANDROID_OPEN_IT,
  ],
  'android-other': otherBrowser('Chrome', Globe),
};

function CopyAddress() {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const address = window.location.origin;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address);
      setState('copied');
    } catch {
      setState('failed');
    }
  };
  return (
    <span className="phone-step__copy">
      <span className="phone-step__address">{address}</span>
      <Button size="sm" onClick={() => void copy()}>
        {state === 'copied' ? 'Copied' : 'Copy'}
      </Button>
      <span role="status" className={state === 'failed' ? 'getapp-dl__hint' : 'visually-hidden'}>
        {state === 'failed' ? 'Copying did not work. Press and hold the address to copy it.' : state === 'copied' ? 'Address copied' : ''}
      </span>
    </span>
  );
}

/** Numbered steps, one tap each, with the button to look for drawn beside it. */
export function PhoneSteps({ kind }: { kind: GuideKind }) {
  return (
    <ol className="phone-steps">
      {GUIDES[kind].map((s, i) => (
        <li key={s.title} className="phone-step">
          <span className="phone-step__num tabular" aria-hidden="true">
            {i + 1}
          </span>
          <span className="phone-step__body">
            <span className="phone-step__title">{s.title}</span>
            <span className="phone-step__text">{s.text}</span>
            {s.copy ? <CopyAddress /> : null}
          </span>
          <span className="phone-step__icon" aria-hidden="true">
            <s.icon />
          </span>
        </li>
      ))}
    </ol>
  );
}

/** Get the app on a phone or tablet: one tap where the browser can do it, else the steps. */
export function PhoneGuide({ kind }: { kind: GuideKind }) {
  const has = usePhoneApp();
  const oneTap = useInstallPrompt() === 'available';
  if (has) {
    return (
      <>
        <p className="getapp-done">Edgeline is on your phone. Open it from its icon.</p>
        <p className="getapp-dl__hint">Did you remove it, or can you not find the icon?</p>
        <Button className="phone-guide__again" onClick={() => setPhoneApp(false)}>
          Show the steps again
        </Button>
      </>
    );
  }
  // In a browser that cannot do it, the app is not on the phone yet at the end of the steps.
  const finishesHere = !kind.endsWith('-other');
  return (
    <>
      <p className="getapp-lead">
        <MonitorSmartphone aria-hidden="true" className="getapp-lead__icon" />
        It takes less than a minute. You do not need the {kind.startsWith('android') ? 'Play Store' : 'App Store'}.
      </p>
      {oneTap ? (
        <>
          <Button variant="primary" size="lg" block onClick={() => void promptInstall()}>
            Install Edgeline
          </Button>
          <p className="getapp-dl__hint">Then tap Install in the box that opens. If nothing happens, follow these steps:</p>
        </>
      ) : null}
      <PhoneSteps kind={kind} />
      {finishesHere ? (
        <div className="phone-guide__done">
          <Button block onClick={() => setPhoneApp(true)}>
            It's on my phone
          </Button>
          <p className="getapp-dl__hint">Tap this when you see the icon. We then stop showing this guide here.</p>
        </div>
      ) : null}
    </>
  );
}
