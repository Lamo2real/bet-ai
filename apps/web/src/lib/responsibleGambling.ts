/**
 * Safer gambling words and support contacts, kept in one place.
 *
 * OWNER: the support contacts below come from the research report the app is
 * based on (UK and US services). Please confirm they are right and current for
 * your country before relying on them, and add your own country's free support
 * line if it is not listed.
 */

export interface SupportContact {
  /** Country or region the service covers. */
  region: string;
  /** What people read: the service name and number, as the service writes it. */
  label: string;
  /** Number for a tel: link (a leading + and digits only). 1-800-GAMBLER is 1-800-426-2537 on a keypad. */
  tel: string;
}

export const MIN_AGE = 18;

export const AGE_NOTE = `${MIN_AGE}+ only.`;

export const LOSS_LIMIT_ADVICE = 'Set a loss limit before you start and stop when you hit it.';

export const SUPPORT_INTRO = 'Free, confidential support:';

export const SUPPORT_CONTACTS: readonly SupportContact[] = [
  { region: 'UK', label: 'GamCare, 0808 8020 133', tel: '+448088020133' },
  { region: 'US', label: '1-800-GAMBLER', tel: '+18004262537' },
];
