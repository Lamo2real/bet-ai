import type { LucideIcon } from 'lucide-react';
import { ChartLine, Ellipsis, HeartPulse, House, Inbox, LifeBuoy, Settings, ShieldUser, Ticket, Timer, Wallet } from 'lucide-react';

export interface NavItem {
  key: string;
  to: string;
  /** Full label (sidebar, sheet). */
  label: string;
  /** Short label for the phone bar and tablet rail (max ~8 characters). */
  short: string;
  icon: LucideIcon;
  /** One line explaining the page, used in the More sheet and as the page eyebrow helper. */
  description: string;
  section: 'today' | 'money' | 'system';
}

export const NAV_ITEMS: NavItem[] = [
  { key: 'home', to: '/', label: 'Home', short: 'Home', icon: House, description: 'Your money and what needs you today.', section: 'today' },
  { key: 'picks', to: '/picks', label: 'Picks', short: 'Picks', icon: Inbox, description: 'Bets the AI suggests. You decide yes or no.', section: 'today' },
  { key: 'live', to: '/live', label: 'Live matches', short: 'Live', icon: Timer, description: 'Matches we are watching, with lineups.', section: 'today' },
  { key: 'bets', to: '/bets', label: 'My bets', short: 'Bets', icon: Ticket, description: 'Every bet you accepted and how it went.', section: 'money' },
  { key: 'accounts', to: '/accounts', label: 'Accounts', short: 'Accounts', icon: Wallet, description: 'Bookmaker accounts and balances.', section: 'money' },
  { key: 'performance', to: '/performance', label: 'Results', short: 'Results', icon: ChartLine, description: 'How good the picks have been so far.', section: 'money' },
  { key: 'settings', to: '/settings', label: 'Settings', short: 'Settings', icon: Settings, description: 'Limits, picks, alerts and the look.', section: 'system' },
  { key: 'health', to: '/health', label: 'System health', short: 'System health', icon: HeartPulse, description: 'Is everything working? Data feeds and logs.', section: 'system' },
  { key: 'help', to: '/help', label: 'Help', short: 'Help', icon: LifeBuoy, description: 'What every word means, in plain language.', section: 'system' },
];

/** Shown only to the administrator (GET /v1/me, role ADMIN). The API refuses everyone else too. */
export const ADMIN_ITEM: NavItem = {
  key: 'admin',
  to: '/admin',
  label: 'People',
  short: 'People',
  icon: ShieldUser,
  description: 'Add and remove people and see their data.',
  section: 'system',
};

export const SECTION_LABELS: Record<NavItem['section'], string> = {
  today: 'Today',
  money: 'Money',
  system: 'System',
};

const byKey = (k: string) => NAV_ITEMS.find((i) => i.key === k)!;

/** Phone bottom bar: 4 icon-only tabs + More (each keeps its word for screen readers). */
export const PHONE_PRIMARY: NavItem[] = [byKey('home'), byKey('picks'), byKey('bets'), byKey('live')];
/** Opened from "More" on phones. */
export const PHONE_MORE: NavItem[] = [byKey('accounts'), byKey('performance'), byKey('settings'), byKey('health'), byKey('help')];

export const MORE_ICON = Ellipsis;

/** Is `item` the active section for `pathname`? */
export function isActive(item: NavItem, pathname: string): boolean {
  if (item.to === '/') return pathname === '/';
  return pathname === item.to || pathname.startsWith(`${item.to}/`);
}
