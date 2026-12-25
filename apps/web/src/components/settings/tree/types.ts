import type { LucideIcon } from 'lucide-react';
import type { BookmakerAccount, Settings } from '../../../api/types';
import type { GlossaryKey } from '../../../lib/glossary';
import type { Fruit } from '../FruitIcon';

export type OrchardId = 'money' | 'picks' | 'alerts' | 'appearance';

/** Things a leaf may need besides Settings (for locks and option lists). */
export interface LeafContext {
  accounts: BookmakerAccount[];
  /** False while the account list is loading or failed to load. */
  accountsLoaded: boolean;
  /** Competition names we know about (from monitored matches and saved settings). */
  competitions: string[];
  /** True only when a real bookmaker is connected and can place bets. */
  liveUnlocked: boolean;
}

export interface ChoiceOption {
  /** null stands for "off" on a nullable setting (for example no rounding step). */
  value: string | number | null;
  label: string;
  /** Second line under the label. */
  hint?: string;
}

export type ControlSpec =
  | { type: 'switch'; onText?: string; offText?: string }
  | { type: 'segmented'; options: ChoiceOption[] }
  /** Paper vs Real money cards, Real money locked until a real bookmaker works. */
  | { type: 'mode' }
  /**
   * Range slider. `store: 'int'` saves the number; `store: 'fraction'` saves a
   * decimal string equal to slider value / 100 ("5" on the slider -> "0.05").
   */
  | { type: 'slider'; min: number; max: number; step: number; store: 'int' | 'fraction'; format: (n: number) => string }
  | { type: 'money' }
  | { type: 'number'; min: number; max: number; suffix?: string }
  /**
   * Decimal string typed by the user, with a unit after it ("1.00" %). `optional`: an empty box
   * saves null (for example "no limit").
   */
  | { type: 'decimal'; min: string; max: string; suffix: string; decimals: number; optional?: boolean; placeholder?: string }
  | { type: 'select'; options: ChoiceOption[] }
  /** Pick several. emptyMeansAll: no chip chosen = everything allowed. */
  | { type: 'chips'; source: 'markets' | 'competitions' | 'bookmakers'; emptyMeansAll: boolean }
  | { type: 'timezone' }
  /** Background gallery and "use my own picture". */
  | { type: 'image' }
  /** The big STOP BETTING switch (POST /v1/stop). */
  | { type: 'stop' }
  /** AI analyst model: Off plus radio cards grouped by provider, from GET /v1/meta aiModels. */
  | { type: 'ai-model' }
  | { type: 'text'; inputMode: 'email' | 'text'; placeholder: string };

export interface DangerPrompt {
  title: string;
  message: string;
  confirmLabel: string;
}

/**
 * One setting. Methods (not arrow properties) so a Leaf<number> is accepted
 * where a Leaf is expected.
 */
export interface Leaf<V = unknown> {
  id: string;
  /** Dotted path into core Settings, e.g. "money.limits.maxStakePerBet". */
  path: string;
  title: string;
  /** One line. Shown under the title in lists and search. */
  description: string;
  /**
   * Shown under the title, written for a 12-year-old. Only for a fact the title and the control do not
   * already say (a limit, a consequence), never a restatement of the description.
   */
  help?: string;
  /** Extra words people may search with ("bet size", "money"). */
  synonyms?: string[];
  glossary?: GlossaryKey;
  control: ControlSpec;
  /** The fruit: what the current value means, in a plain sentence. Also the confirm dialog's text. */
  fruit(value: V, s: Settings): string;
  /**
   * The fruit only repeats the control (a named choice, an on or off switch): no line under the
   * control, the sentence is kept for the confirm dialog.
   */
  quietFruit?: boolean;
  /** Short value for rows and the confirm dialog ("EUR 10.00"). */
  summary(value: V, s: Settings): string;
  /** Plain problem with a typed value, or null when it is fine. */
  validate?(value: V, s: Settings): string | null;
  /** Hide the leaf unless this is true (e.g. only the chosen stake method). */
  visibleWhen?(s: Settings): boolean;
  /** Reason the leaf cannot be changed right now, or null. */
  disabledReason?(s: Settings, ctx: LeafContext): string | null;
  /** Danger rules on top of core SAFE_LIMIT_WARNINGS. */
  extraDanger?(next: Settings, prev: Settings): DangerPrompt | null;
  /** Title and button for the confirm dialog when a core warning fires. */
  dangerTitle?: string;
  dangerConfirm?: string;
  /** Apply instantly while dragging or choosing (appearance). */
  preview?: boolean;
}

/** What search needs to know about a setting. */
export type SettingText = Pick<Leaf, 'id' | 'title' | 'description' | 'help' | 'synonyms'> & { control?: ControlSpec };

export interface Branch {
  id: string;
  /** With a single leaf, the same name as the leaf. */
  title: string;
  /** Left out when the branch has one leaf: the leaf says it. */
  description?: string;
  leaves: Leaf[];
  /** Built-in panel shown above the leaves (e.g. the connected accounts list). */
  widget?: 'connected-accounts' | 'glass-sample' | 'sounds';
  /** The widget is a setting kept on this device, not in Settings. Search finds it like a leaf. */
  deviceSetting?: SettingText;
  /** False hides "Reset this branch to safe values". */
  resettable?: boolean;
  /** Words on the reset button, when "Reset ... to safe values" reads oddly for this branch. */
  resetLabel?: string;
}

export interface Tree {
  id: string;
  title: string;
  description: string;
  icon: LucideIcon;
  branches: Branch[];
  /** Current value in a few words, for the phone list rows. */
  summary(s: Settings, ctx: LeafContext): string;
}

export interface Orchard {
  id: OrchardId;
  number: 1 | 2 | 3 | 4;
  title: string;
  description: string;
  fruit: Fruit;
  /** CSS colour token for the fruit tile. Never the only signal. */
  accent: string;
  trees: Tree[];
  summary(s: Settings, ctx: LeafContext): string;
}

/**
 * Types a leaf against its own value type (so fruit, summary and validate see a number, a string or a
 * list), then widens it for the branch lists. The Leaf callbacks are declared as methods, whose
 * parameters TypeScript checks bivariantly, so the widening needs no cast.
 */
export function leaf<V>(l: Leaf<V>): Leaf {
  return l;
}
