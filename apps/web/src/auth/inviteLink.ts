/**
 * The button in the welcome email opens the app at `/?email=name@example.com`. The email is read from
 * the address, put in the sign-in form and removed from the address bar. Only the email travels in the
 * link. The temporary password is never put in a link (docs/SECURITY.md): the person pastes it from the
 * email, so it also works when they type it.
 */
const EMAIL = /^[^@\s<>"'&%]{1,64}@[^@\s<>"'&%]{1,255}\.[^@\s<>"'&%]{2,}$/;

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
