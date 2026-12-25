import { Bell, BellRing, Link2, Zap } from 'lucide-react';
import type { Settings } from '../../../api/types';
import { ORCHARD_TITLE } from './format';
import { leaf, type Orchard } from './types';

/**
 * Channels that are designed but not built (docs/STATUS.md). They are shown, switched off and locked,
 * so nobody types an address for something that sends nothing.
 */
const CHANNELS: { key: 'email' | 'push' | 'telegram'; title: string; about: string; synonyms: string[] }[] = [
  { key: 'email', title: 'Email alerts', about: 'Alerts by email.', synonyms: ['email', 'mail'] },
  { key: 'push', title: 'Push alerts', about: 'A pop-up on your phone, even when the app is closed.', synonyms: ['push', 'phone', 'mobile'] },
  { key: 'telegram', title: 'Telegram alerts', about: 'A message in the Telegram chat app.', synonyms: ['telegram', 'chat', 'message'] },
];

type TriggerKey = keyof Settings['alerts']['triggers'];
interface Trigger {
  key: TriggerKey;
  title: string;
  about: string;
  /** Nothing sends this alert yet, so the switch is shown locked. */
  later?: boolean;
}
const TRIGGERS: Trigger[] = [
  { key: 'newRecommendation', title: 'A new pick arrives', about: 'a new pick is waiting for you' },
  { key: 'lineupChange', title: 'A lineup changes', about: 'a team changes its starting players' },
  { key: 'oddsMoved', title: 'The odds move', about: 'the price of a pick changes a lot' },
  { key: 'marketSuspended', title: 'A bet is paused', about: 'a bookmaker pauses a bet you care about', later: true },
  { key: 'betResult', title: 'A bet finishes', about: 'one of your bets wins, loses or is cancelled' },
  { key: 'feedFailure', title: 'Data stops coming', about: 'a data source stops working', later: true },
  { key: 'riskLimit', title: 'A limit is reached', about: 'one of your limits blocks a bet' },
];

function triggerLeaf(t: Trigger) {
  return leaf<boolean>({
    id: `alerts-triggers-${t.key}`,
    path: `alerts.triggers.${t.key}`,
    title: t.title,
    description: t.later ? `Coming later. Alert me when ${t.about}.` : `Alert me when ${t.about}.`,
    synonyms: ['alert', 'notification', 'notify', 'trigger', 'event'],
    control: { type: 'switch' },
    quietFruit: true,
    disabledReason: t.later ? () => 'Coming later. We cannot send this alert yet.' : undefined,
    fruit: (v) =>
      t.later ? 'Coming later. We cannot send this alert yet.' : v ? `You will be told when ${t.about}.` : `You will not be told when ${t.about}.`,
    summary: (v) => (t.later ? 'Coming later' : v ? 'On' : 'Off'),
  });
}

const ALWAYS_TOLD = 'You are always told when a bet fails and about Stop betting.';

export const alertsOrchard: Orchard = {
  id: 'alerts',
  number: 3,
  title: ORCHARD_TITLE.alerts,
  description: 'Your bookmaker accounts, and when and where we tell you things.',
  fruit: 'orange',
  accent: 'var(--orchard-orange)',
  summary: (_s, ctx) =>
    ctx.accountsLoaded
      ? `${ctx.accounts.length} ${ctx.accounts.length === 1 ? 'account' : 'accounts'}, alerts in the app`
      : 'Alerts in the app',
  trees: [
    {
      id: 'accounts',
      title: 'Connected accounts',
      description: 'The bookmaker accounts linked to this app.',
      icon: Link2,
      summary: (_s, ctx) => (!ctx.accountsLoaded ? 'See the list' : ctx.accounts.length === 0 ? 'None yet' : `${ctx.accounts.length} linked`),
      branches: [
        {
          id: 'accounts',
          title: 'Your bookmakers',
          description: 'Read only. Accounts cannot be added or changed yet.',
          widget: 'connected-accounts',
          resettable: false,
          leaves: [],
        },
      ],
    },
    {
      id: 'channels',
      title: 'Where to alert me',
      description: 'In the app. Email, push and Telegram come later.',
      icon: Bell,
      summary: () => 'In the app only',
      branches: [
        {
          id: 'later',
          title: 'Coming later',
          description: 'Alerts show in the app. These channels are planned but not built yet, so they cannot be switched on.',
          resettable: false,
          leaves: CHANNELS.map((c) =>
            leaf<boolean>({
              id: `alerts-channels-${c.key}-enabled`,
              path: `alerts.channels.${c.key}.enabled`,
              title: c.title,
              description: `Coming later. ${c.about}`,
              synonyms: [...c.synonyms, 'notification', 'alert'],
              control: { type: 'switch' },
              quietFruit: true,
              disabledReason: () => `Coming later. ${c.about}`,
              fruit: () => 'Coming later. Alerts show in the app.',
              summary: () => 'Coming later',
            }),
          ),
        },
      ],
    },
    {
      id: 'triggers',
      title: 'What to alert me about',
      description: 'Which events send you an alert.',
      icon: BellRing,
      summary: (s) => {
        const ready = TRIGGERS.filter((t) => !t.later);
        return `${ready.filter((t) => s.alerts.triggers[t.key]).length} of ${ready.length} events`;
      },
      branches: [
        {
          id: 'triggers',
          title: 'Tell me when',
          description: `Switch off what you do not care about. ${ALWAYS_TOLD}`,
          leaves: TRIGGERS.filter((t) => !t.later).map(triggerLeaf),
        },
        {
          id: 'later',
          title: 'Coming later',
          description: 'Planned alerts. They cannot be switched on yet.',
          resettable: false,
          leaves: TRIGGERS.filter((t) => t.later).map(triggerLeaf),
        },
      ],
    },
    {
      id: 'threshold',
      title: 'Alert threshold',
      description: 'Only alert me about strong picks.',
      icon: Zap,
      summary: (s) => `Confidence ${s.alerts.minConfidenceToNotify}+`,
      branches: [
        {
          id: 'threshold',
          title: 'Lowest confidence for an alert',
          leaves: [
            leaf<number>({
              id: 'alerts-minConfidenceToNotify',
              path: 'alerts.minConfidenceToNotify',
              title: 'Lowest confidence for an alert',
              description: 'Picks below this do not send an alert.',
              help: 'Picks below this still appear in the app, they just do not ping you.',
              synonyms: ['alert', 'confidence', 'threshold', 'notify'],
              glossary: 'confidence',
              control: { type: 'slider', min: 1, max: 100, step: 1, store: 'int', format: (n) => `${n} of 100` },
              fruit: (v) => `You get an alert only for picks with confidence ${v} or more.`,
              summary: (v) => `${v} or more`,
            }),
          ],
        },
      ],
    },
  ],
};
