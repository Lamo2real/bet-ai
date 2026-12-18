import type { LucideIcon } from 'lucide-react';
import { ChartLine, Ellipsis, MonitorDown, HeartPulse, House, Inbox, LifeBuoy, OctagonX, Settings, ShieldUser, Ticket, Timer, Wallet } from 'lucide-react';

export interface NavItem {
  key: string;
  to: string;
  /** Full label (sidebar, sheet). */
  label: string;
  /** Short label for the phone bar and tablet rail (max ~8 characters). */
  short: string;
  icon: LucideIcon;
  /** One line explaining the page, used in the More sheet and the command palette. */
  description: string;
  section: 'today' | 'money' | 'system';
}

export const NAV_ITEMS: NavItem[] = [
  { key: 'home', to: '/', label: 'Home', short: 'Home', icon: House, description: 'Your money and what needs you today.', section: 'today' },
  { key: 'picks', to: '/picks', label: 'Picks', short: 'Picks', icon: Inbox, description: 'Bets the AI suggests. You decide yes or no.', section: 'today' },
  { key: 'live', to: '/live', label: 'Matches', short: 'Matches', icon: Timer, description: 'Coming matches, with lineups and role changes.', section: 'today' },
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

/**
 * STOP BETTING, in the phone More sheet and in the System group of the tablet rail and desktop sidebar
 * (PRD FR-4: reachable from every page in at most 2 taps). It only opens the Emergency stop leaf with
 * the switch focused; turning it on is still one deliberate tap there, never from the navigation. It is
 * a plain link, never the current page (Settings stays the active item there), and it is kept out of
 * NAV_ITEMS so the search palette does not offer a shortcut that focuses the switch.
 */
export const STOP_LEAF_PATH = '/settings/money/stop';
export const STOP_ITEM: NavItem = {
  key: 'stop',
  to: `${STOP_LEAF_PATH}#leaf-money-globalStop`,
  label: 'Stop betting',
  short: 'Stop',
  icon: OctagonX,
  description: 'Emergency stop. Opens the switch that blocks every new bet.',
  section: 'system',
};

/**
 * Get the app: downloads for Mac, Windows and Linux, and Home Screen steps for phones. It sits with the
 * account actions (next to Sign out in the sidebar and rail, before Sign out in the phone More sheet)
 * rather than in the page list, and the search palette offers it as a page.
 */
export const GET_APP_ITEM: NavItem = {
  key: 'get-app',
  to: '/get-app',
  label: 'Get the app',
  short: 'Get app',
  icon: MonitorDown,
  description: 'Edgeline in its own window on your computer or phone.',
  section: 'system',
};

/** Every page the search palette offers, in navigation order. */
export const PALETTE_PAGES: NavItem[] = [...NAV_ITEMS, GET_APP_ITEM];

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
