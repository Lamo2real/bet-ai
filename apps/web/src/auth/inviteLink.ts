/**
 * The button in the welcome email opens the app at `/?email=name@example.com`. The email is read from
 * the address, put in the sign-in form and removed from the address bar. Only the email travels in the
 * link. The temporary password is never put in a link (docs/SECURITY.md): the person pastes it from the
 * email, so it also works when they type it.
 */
const EMAIL = /^[a-z0-9][a-z0-9._+-]{0,63}@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/;

/** The email in `?email=`, or null. A `+` stays a plus (it is part of many addresses), it is not a space. */
export function inviteEmailFromSearch(search: string): string | null {
  const m = /[?&]email=([^&#]*)/.exec(search);
  if (!m?.[1]) return null;
  let value: string;
  try {
    value = decodeURIComponent(m[1]);
  } catch {
    return null;
  }
  value = value.trim().toLowerCase();
  return value.length <= 254 && EMAIL.test(value) ? value : null;
}

/** Removes `email` from the address bar without adding a history entry, so it is not kept or shared. */
export function stripInviteEmail(): void {
  const url = new URL(window.location.href);
  if (!url.searchParams.has('email')) return;
  url.searchParams.delete('email');
  window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
}

const KEY = 'betai.invitedEmail';

/**
 * The invited email is kept in this tab until sign-in works, so a person who goes to the mail app to
 * copy the password and comes back to a reloaded tab still sees their email. It is not a secret (it is
 * the address the email went to) and it is removed after sign-in. The password is never kept.
 */
export function rememberInviteEmail(email: string): void {
  try {
    window.sessionStorage.setItem(KEY, email);
  } catch {
    /* private mode: the link still works the first time */
  }
}

export function recallInviteEmail(): string | null {
  try {
    const v = window.sessionStorage.getItem(KEY);
    return v && EMAIL.test(v) ? v : null;
  } catch {
    return null;
  }
}

export function forgetInviteEmail(): void {
  try {
    window.sessionStorage.removeItem(KEY);
  } catch {
    /* nothing to forget */
  }
}

const SAVED_KEY = 'betai.newPasswordSaved';

/**
 * Set when a first sign-in has saved the person's own password but is not finished yet (the code app
 * step is still to come). After a reload or a timeout the temporary password no longer works, so the
 * screens must not ask for it again. Holds the email only, and is removed after sign-in.
 */
export function rememberNewPasswordSaved(email: string): void {
  try {
    window.sessionStorage.setItem(SAVED_KEY, email.trim().toLowerCase());
  } catch {
    /* private mode: the screen says it right away anyway */
  }
}

export function recallNewPasswordSaved(): string | null {
  try {
    return window.sessionStorage.getItem(SAVED_KEY);
  } catch {
    return null;
  }
}

export function forgetNewPasswordSaved(): void {
  try {
    window.sessionStorage.removeItem(SAVED_KEY);
  } catch {
    /* nothing to forget */
  }
}
