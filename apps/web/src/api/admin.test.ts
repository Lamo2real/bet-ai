import { describe, expect, it } from 'vitest';
import { joinPeople, personState, type Person, type SignIn } from './admin';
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
