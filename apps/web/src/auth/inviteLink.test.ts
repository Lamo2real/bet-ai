import { afterEach, describe, expect, it } from 'vitest';
import { forgetInviteEmail, inviteEmailFromSearch, recallInviteEmail, rememberInviteEmail, stripInviteEmail } from './inviteLink';

describe('inviteEmailFromSearch', () => {
  it('reads and lower-cases the email', () => {
    expect(inviteEmailFromSearch('?email=Nina@Example.test')).toBe('nina@example.test');
  });
  it('keeps a plus sign and decodes percent escapes', () => {
    expect(inviteEmailFromSearch('?email=nina+tips@example.test')).toBe('nina+tips@example.test');
    expect(inviteEmailFromSearch('?email=nina%40example.test')).toBe('nina@example.test');
  });
  it('ignores anything that is not an email, and a broken escape', () => {
    expect(inviteEmailFromSearch('?email=not-an-email')).toBeNull();
    expect(inviteEmailFromSearch('?email=%E0%A4%A')).toBeNull();
    expect(inviteEmailFromSearch('?email=')).toBeNull();
    expect(inviteEmailFromSearch('')).toBeNull();
    expect(inviteEmailFromSearch('?email=a%22b@example.test')).toBeNull();
    for (const bad of ['{####}@x.test', 'a%23b@x.test', 'a%3Fx=1@x.test', 'a%3Bb@x.test', 'a{username}@x.test', 'x@y.test/../z.test', "o'brien@x.test"]) {
      expect(inviteEmailFromSearch(`?email=${bad}`)).toBeNull();
    }
  });
  it('never reads a password from the link', () => {
    expect(inviteEmailFromSearch('?email=nina@example.test&password=Secret')).toBe('nina@example.test');
  });
});

describe('stripInviteEmail', () => {
  afterEach(() => window.history.replaceState(null, '', '/'));
  it('removes email from the address bar and keeps the rest', () => {
    window.history.replaceState(null, '', '/picks?email=nina@example.test&x=1#top');
    const before = window.history.length;
    stripInviteEmail();
    expect(window.location.search).toBe('?x=1');
    expect(window.location.hash).toBe('#top');
    expect(window.history.length).toBe(before);
  });
});

describe('remembering the invited email in this tab', () => {
  afterEach(() => window.sessionStorage.clear());
  it('keeps it across a reload until sign-in, and only a valid address', () => {
    expect(recallInviteEmail()).toBeNull();
    rememberInviteEmail('nina@example.test');
    expect(recallInviteEmail()).toBe('nina@example.test');
    forgetInviteEmail();
    expect(recallInviteEmail()).toBeNull();
    window.sessionStorage.setItem('betai.invitedEmail', '<b>@x.test');
    expect(recallInviteEmail()).toBeNull();
  });
});
