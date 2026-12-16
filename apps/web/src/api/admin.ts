/**
 * The administrator's calls. People are the join of two sources: the sign-ins (Cognito, through the
 * identity function) and what the app knows about each person (the API). Pages use these hooks only.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, callWithBody, rawCall } from './client';
import type { AdminUser } from './types';

const IDENTITY = '/v1/admin/identity/users';

/** One sign-in, as the identity function describes it. */
export interface SignIn {
  sub: string;
  email: string | null;
  enabled: boolean;
  /** Cognito status, for example FORCE_CHANGE_PASSWORD (invited, has not signed in yet) or CONFIRMED. */
  status: string | null;
  createdAtUtc: string | null;
  isAdmin: boolean;
}

/** A person as the admin page shows them. `data` is missing until they first sign in. */
export interface Person {
  signIn: SignIn;
  data: AdminUser | null;
}

export type PersonState = 'ADMIN' | 'INVITED' | 'ACTIVE' | 'OFF' | 'REMOVING';

export function personState(p: Person): PersonState {
  if (p.signIn.isAdmin) return 'ADMIN';
  // Their data was cleared but the sign-in is still there: the removal did not finish, so it can be retried.
  if (p.data?.status === 'REMOVED') return 'REMOVING';
  if (!p.signIn.enabled || p.data?.status === 'DISABLED') return 'OFF';
  if (p.signIn.status === 'FORCE_CHANGE_PASSWORD') return 'INVITED';
  return 'ACTIVE';
}

export const adminKeys = {
  all: ['admin'] as const,
  people: ['admin', 'people'] as const,
  person: (id: string, part: string) => ['admin', 'person', id, part] as const,
};

/** Joins sign-ins with app data, newest sign-in first. A removed person is listed only while their sign-in still exists. */
export function joinPeople(signIns: readonly SignIn[], users: readonly AdminUser[]): Person[] {
  const bySub = new Map(users.map((u) => [u.signInId, u]));
  return signIns
    .map((signIn) => ({ signIn, data: bySub.get(signIn.sub) ?? null }))
    .sort((a, b) => (b.signIn.createdAtUtc ?? '').localeCompare(a.signIn.createdAtUtc ?? ''));
}

export function usePeople() {
  return useQuery({
    queryKey: adminKeys.people,
    queryFn: async ({ signal }) => {
      const [identity, app] = await Promise.all([
        rawCall<{ users: SignIn[] }>('GET', IDENTITY),
        callWithBody(() => api.GET('/v1/admin/users', { signal })),
      ]);
      return joinPeople(identity.users, app.users);
    },
  });
}

function useRefreshPeople() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: adminKeys.all });
}

export function useInvite() {
  const refresh = useRefreshPeople();
  return useMutation({
    mutationFn: (email: string) => rawCall<SignIn>('POST', IDENTITY, { email }),
    onSettled: refresh,
  });
}

export function useResendInvite() {
  return useMutation({ mutationFn: (sub: string) => rawCall('POST', `${IDENTITY}/${sub}/resend`) });
}

/**
 * Turn a person off or on. Turning off locks them out of the app first (it takes effect within a minute),
 * then stops the sign-in; turning on does it the other way round, so nobody is ever half on.
 */
export function useSetAccess() {
  const refresh = useRefreshPeople();
  return useMutation({
    mutationFn: async ({ person, on }: { person: Person; on: boolean }) => {
      const { signIn, data } = person;
      const setApp = () =>
        data
          ? callWithBody(() =>
              api.POST('/v1/admin/users/{id}/status', {
                params: { path: { id: data.id } },
                body: { status: on ? 'ACTIVE' : 'DISABLED' },
              }),
            )
          : Promise.resolve(null);
      const setSignIn = () => rawCall('POST', `${IDENTITY}/${signIn.sub}/${on ? 'enable' : 'disable'}`);
      if (on) {
        await setSignIn();
        await setApp();
      } else {
        await setApp();
        await setSignIn();
      }
    },
    onSettled: refresh,
  });
}

/** Remove a person: clear their personal data in the app, then delete the sign-in. */
export function useRemovePerson() {
  const refresh = useRefreshPeople();
  return useMutation({
    mutationFn: async (person: Person) => {
      if (person.data) {
        const id = person.data.id;
        await callWithBody(() => api.DELETE('/v1/admin/users/{id}', { params: { path: { id } } }));
      }
      await rawCall('DELETE', `${IDENTITY}/${person.signIn.sub}`);
    },
    onSettled: refresh,
  });
}

// ---- One person's data (read, plus the few things the administrator may change) ----

export function usePersonSettings(id: string) {
  return useQuery({
    queryKey: adminKeys.person(id, 'settings'),
    queryFn: ({ signal }) => callWithBody(() => api.GET('/v1/admin/users/{id}/settings', { params: { path: { id } }, signal })),
  });
}

export function usePersonBets(id: string) {
  return useQuery({
    queryKey: adminKeys.person(id, 'bets'),
    queryFn: ({ signal }) => callWithBody(() => api.GET('/v1/admin/users/{id}/bets', { params: { path: { id } }, signal })),
  });
}

export function usePersonPicks(id: string) {
  return useQuery({
    queryKey: adminKeys.person(id, 'picks'),
    queryFn: ({ signal }) => callWithBody(() => api.GET('/v1/admin/users/{id}/picks', { params: { path: { id } }, signal })),
  });
}

export function usePersonAccounts(id: string) {
  return useQuery({
    queryKey: adminKeys.person(id, 'accounts'),
    queryFn: ({ signal }) => callWithBody(() => api.GET('/v1/admin/users/{id}/accounts', { params: { path: { id } }, signal })),
  });
}

export function usePersonNotifications(id: string) {
  return useQuery({
    queryKey: adminKeys.person(id, 'notifications'),
    queryFn: ({ signal }) =>
      callWithBody(() => api.GET('/v1/admin/users/{id}/notifications', { params: { path: { id } }, signal })),
  });
}

export function useDeletePersonNotification(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (notificationId: string) =>
      callWithBody(() =>
        api.DELETE('/v1/admin/users/{id}/notifications/{notification_id}', {
          params: { path: { id, notification_id: notificationId } },
        }),
      ),
    onSettled: () => qc.invalidateQueries({ queryKey: adminKeys.person(id, 'notifications') }),
  });
}

/** Switch STOP BETTING on for a person. There is no way to switch it off: that stays their decision. */
export function useStopPersonBetting(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => callWithBody(() => api.POST('/v1/admin/users/{id}/stop', { params: { path: { id } } })),
    onSettled: () => qc.invalidateQueries({ queryKey: adminKeys.person(id, 'settings') }),
  });
}
