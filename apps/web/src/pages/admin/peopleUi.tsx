import type { PersonState } from '../../api/admin';
import type { StatusTone } from '../../components/ui/StatusChip';

/** The words for each state, in plain language. The three the owner sees most are Invited, Active and Turned off. */
export const STATE: Record<PersonState, { label: string; tone: StatusTone; explain: string }> = {
  ADMIN: { label: 'Administrator', tone: 'info', explain: 'This is you. Your own sign-in cannot be changed here.' },
  ACTIVE: { label: 'Active', tone: 'positive', explain: 'Can sign in and use the app.' },
  INVITED: { label: 'Invited', tone: 'expected', explain: 'Has the welcome email. Has not chosen a password yet.' },
  OFF: { label: 'Turned off', tone: 'warning', explain: 'Cannot sign in. Their data is kept.' },
  REMOVING: {
    label: 'Removal not finished',
    tone: 'warning',
    explain: 'Their data was cleared but their sign-in is still there. Finish removing them.',
  },
};

/** One or two capital letters for the round picture. Never reads a name aloud: the circle is decorative. */
export function initials(name: string): string {
  const words = name
    .replace(/@.*$/, '')
    .split(/[\s._-]+/)
    .filter(Boolean);
  const first = words[0] ?? '?';
  const last = words.length > 1 ? (words[words.length - 1] ?? '') : '';
  return `${Array.from(first)[0] ?? ''}${Array.from(last)[0] ?? ''}`.toUpperCase();
}

export function Avatar({ name, size = 'md' }: { name: string; size?: 'md' | 'lg' }) {
  return (
    <span className={`adm-avatar adm-avatar--${size}`} aria-hidden="true">
      {initials(name)}
    </span>
  );
}

export const EMAIL_PATTERN = /^[^@\s<>"'&%]{1,64}@[^@\s<>"'&%]{1,255}\.[^@\s<>"'&%]{2,}$/;

/** The same rule the server uses, so a mistake is explained while typing and never reaches it. */
export function emailProblem(raw: string): string | null {
  const v = raw.trim();
  if (!v) return 'Enter their email address.';
  if (!EMAIL_PATTERN.test(v)) return 'That does not look like an email address. Try name@example.com.';
  return null;
}

export function nameProblem(raw: string): string | null {
  const v = raw.trim().replace(/\s+/g, ' ');
  if (!v) return 'Enter their name.';
  if (v.length > 80) return 'Use 80 characters or fewer.';
  if (/[<>]/.test(v)) return 'The name cannot contain < or >.';
  return null;
}

export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
