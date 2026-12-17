import { describe, expect, it } from 'vitest';
import { joinPeople, needsSync, personName, personState, type Person, type SignIn } from './admin';
import type { AdminUser } from './types';

const signIn = (over: Partial<SignIn> = {}): SignIn => ({
  sub: 's1',
  email: 'a@example.test',
  enabled: true,
  status: 'CONFIRMED',
  createdAtUtc: '2026-12-01T10:00:00Z',
  isAdmin: false,
  ...over,
});

const data = (over: Partial<AdminUser> = {}): AdminUser => ({
  id: 'u1',
  signInId: 's1',
  displayName: 'a',
  email: 'a@example.test',
  role: 'USER',
  status: 'ACTIVE',
  createdAtUtc: '2026-12-01T10:00:00Z',
  lastSeenAtUtc: null,
  picksWaiting: 0,
  bets: 0,
  accounts: 0,
  ...over,
});

describe('joinPeople', () => {
  it('matches sign-ins with app data by sign-in id and keeps people who never signed in', () => {
    const people = joinPeople([signIn(), signIn({ sub: 's2', email: 'b@example.test' })], [data()]);
    expect(people.map((p) => [p.signIn.sub, p.data?.id ?? null])).toEqual([
      ['s1', 'u1'],
      ['s2', null],
    ]);
  });

  it('lists the newest sign-in first and keeps an unfinished removal so it can be retried', () => {
    const people = joinPeople(
      [
        signIn({ sub: 'old', createdAtUtc: '2026-01-01T00:00:00Z' }),
        signIn({ sub: 'new', createdAtUtc: '2026-12-01T00:00:00Z' }),
        signIn({ sub: 'gone' }),
      ],
      [data({ id: 'x', signInId: 'gone', status: 'REMOVED' })],
    );
    expect(people.map((p) => p.signIn.sub)).toEqual(['gone', 'new', 'old']);
    expect(personState(people[0]!)).toBe('REMOVING');
  });
});

describe('personState', () => {
  const person = (s: Partial<SignIn>, d: AdminUser | null = null): Person => ({ signIn: signIn(s), data: d });
  it('names the four states', () => {
    expect(personState(person({ isAdmin: true }))).toBe('ADMIN');
    expect(personState(person({ status: 'FORCE_CHANGE_PASSWORD' }))).toBe('INVITED');
    expect(personState(person({}, data()))).toBe('ACTIVE');
  });
  it('is OFF when either the sign-in or the app account is off', () => {
    expect(personState(person({ enabled: false }))).toBe('OFF');
    expect(personState(person({}, data({ status: 'DISABLED' })))).toBe('OFF');
  });
});

describe('needsSync', () => {
  const nina = signIn({ sub: 's1', name: 'Nina Example', email: 'nina@example.test' });
  const row = (over: Partial<AdminUser> = {}) => data({ displayName: 'Nina Example', email: 'nina@example.test', ...over });
  it('is false when everything matches, and for a removed person', () => {
    expect(needsSync([nina], [row()])).toBe(false);
    expect(needsSync([nina], [row({ status: 'REMOVED', displayName: 'Removed user', email: null })])).toBe(false);
  });
  it('is false when the server stored the same name with spaces folded', () => {
    expect(needsSync([{ ...nina, name: 'Nina   Example ' }], [row()])).toBe(false);
  });
  it('is true for a missing row, a different name or an email not copied yet', () => {
    expect(needsSync([nina], [])).toBe(true);
    expect(needsSync([{ ...nina, name: 'Nina Two' }], [row()])).toBe(true);
    expect(needsSync([nina], [row({ email: null })])).toBe(true);
  });
});

describe('personName', () => {
  it('prefers the name, then the app row, then the email, and never shows an id', () => {
    const base = signIn({ sub: 's1', name: 'Nina Example' });
    expect(personName({ signIn: base, data: null })).toBe('Nina Example');
    expect(personName({ signIn: { ...base, name: null }, data: data({ displayName: 'From app' }) })).toBe('From app');
    expect(personName({ signIn: { ...base, name: null }, data: data({ displayName: 's1' }) })).toBe('a@example.test');
    expect(personName({ signIn: { ...base, name: null, email: null }, data: null })).toBe('Someone');
  });
});
