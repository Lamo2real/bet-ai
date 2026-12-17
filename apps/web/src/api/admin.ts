/**
 * The administrator's calls. People are the join of two sources: the sign-ins (Cognito, through the
 * identity function) and what the app knows about each person (the API). Pages use these hooks only.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiClientError, callWithBody, rawCall } from './client';
import type { AdminUser } from './types';

const IDENTITY = '/v1/admin/identity/users';

/** One sign-in, as the identity function describes it. */
export interface SignIn {
  sub: string;
  email: string | null;
  /** The name the administrator gave (Cognito attribute `name`). Missing for sign-ins made before names existed. */
  name?: string | null;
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

/** The name to show for someone: their name, else their email, else a plain fallback. */
export function personName(p: Person): string {
  const fromData = p.data && p.data.displayName !== p.signIn.sub && p.data.displayName !== 'You' ? p.data.displayName : null;
  return p.signIn.name?.trim() || fromData || p.signIn.email || 'Someone';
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

/** The name as the server stores it: spaces folded, markup characters dropped, at most 80 characters. */
export function storedName(raw: string): string {
  return raw.replace(/[<>]/g, '').split(/\s+/).filter(Boolean).join(' ').slice(0, 80).trim();
}

/** True when the app's rows differ from the sign-ins (a missing row, or a name or email not copied yet). */
export function needsSync(signIns: readonly SignIn[], users: readonly AdminUser[]): boolean {
  const bySub = new Map(users.map((u) => [u.signInId, u]));
  return signIns.some((s) => {
    const u = bySub.get(s.sub);
    if (!u) return true;
    if (u.status === 'REMOVED') return false;
    return (s.name && storedName(s.name) && u.displayName !== storedName(s.name)) || (s.email && !u.email) || false;
  });
}

/**
 * The sign-ins joined with the app's rows. When they differ (someone was just added, renamed, or an
 * earlier step failed halfway) the server is asked to bring its rows in line. That call is safe to
 * repeat, and if it fails the list still shows, so one failed step never hides anyone.
 */
export function usePeople() {
  return useQuery({
    queryKey: adminKeys.people,
    queryFn: async ({ signal }) => {
      const [identity, app] = await Promise.all([
        rawCall<{ users: SignIn[] }>('GET', IDENTITY),
        callWithBody(() => api.GET('/v1/admin/users', { signal })),
      ]);
      let users = app.users;
      if (needsSync(identity.users, users)) {
        try {
          const synced = await callWithBody(() =>
            api.POST('/v1/admin/users/sync', {
              body: { signIns: identity.users.map((s) => ({ signInId: s.sub, email: s.email, name: s.name ?? null })) },
              signal,
            }),
          );
          users = synced.users;
        } catch {
          // Keep the list we have. The next load tries again.
        }
      }
      return joinPeople(identity.users, users);
    },
  });
}

function useRefreshPeople() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: adminKeys.all });
}

/** Add a person. The sign-in is made first; the app's own row follows when the list reloads (safe to repeat). */
export function useInvite() {
  const refresh = useRefreshPeople();
  return useMutation({
    mutationFn: (input: { email: string; name: string }) => rawCall<SignIn>('POST', IDENTITY, input),
    onSettled: refresh,
  });
}

/**
 * Rename. The sign-in's name changes first (it is the source of truth), then the app's row is brought
 * in line by the reload. The new name shows at once, and goes back if it could not be saved.
 */
export function useRenamePerson() {
  const qc = useQueryClient();
  const refresh = useRefreshPeople();
  return useMutation({
    mutationFn: ({ person, name }: { person: Person; name: string }) =>
      rawCall('PATCH', `${IDENTITY}/${person.signIn.sub}`, { name }),
    onMutate: async ({ person, name }) => {
      await qc.cancelQueries({ queryKey: adminKeys.people });
      const before = qc.getQueryData<Person[]>(adminKeys.people);
      qc.setQueryData<Person[]>(adminKeys.people, (list) =>
        list?.map((p) =>
          p.signIn.sub === person.signIn.sub
            ? { signIn: { ...p.signIn, name }, data: p.data ? { ...p.data, displayName: name } : null }
            : p,
        ),
      );
      return { before };
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.before) qc.setQueryData(adminKeys.people, ctx.before);
    },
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
  const qc = useQueryClient();
  const refresh = useRefreshPeople();
  return useMutation({
    onMutate: async ({ person, on }: { person: Person; on: boolean }) => {
      await qc.cancelQueries({ queryKey: adminKeys.people });
      const before = qc.getQueryData<Person[]>(adminKeys.people);
      qc.setQueryData<Person[]>(adminKeys.people, (list) =>
        list?.map((p) =>
          p.signIn.sub === person.signIn.sub
            ? {
                signIn: { ...p.signIn, enabled: on },
                data: p.data ? { ...p.data, status: on ? ('ACTIVE' as const) : ('DISABLED' as const) } : null,
              }
            : p,
        ),
      );
      return { before };
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.before) qc.setQueryData(adminKeys.people, ctx.before);
    },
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

/** True for the answer "that sign-in is already gone", which is what a finished removal looks like on a retry. */
const alreadyGone = (e: unknown) => e instanceof ApiClientError && (e.code === 'NOT_FOUND' || e.status === 404);

/**
 * Remove a person: clear their personal data in the app, then delete the sign-in. Both steps are safe
 * to repeat, so a failure in between is fixed by pressing the button again ("Removal not finished").
 */
export function useRemovePerson() {
  const refresh = useRefreshPeople();
  return useMutation({
    mutationFn: async (person: Person) => {
      if (person.data) {
        const id = person.data.id;
        await callWithBody(() => api.DELETE('/v1/admin/users/{id}', { params: { path: { id } } }));
      }
      try {
        await rawCall('DELETE', `${IDENTITY}/${person.signIn.sub}`);
      } catch (e) {
        if (!alreadyGone(e)) throw e;
      }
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
