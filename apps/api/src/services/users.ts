/** Users. Dev auth uses one local user; Cognito users are created on first sign-in. */
import { eq } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { users } from '../db/schema.js';

export interface AppUser {
  id: string;
  displayName: string;
  email: string | null;
}

export const LOCAL_USER: AppUser = { id: 'local-user', displayName: 'You', email: null };

/** Make sure the user row exists. Returns the stored user. */
export async function ensureUser(
  db: Db,
  u: { id: string; authSubject: string; displayName: string; email?: string | null },
): Promise<AppUser> {
  const [existing] = await db.select().from(users).where(eq(users.authSubject, u.authSubject)).limit(1);
  if (existing) return { id: existing.id, displayName: existing.displayName, email: existing.email };
  await db
    .insert(users)
    .values({ id: u.id, authSubject: u.authSubject, displayName: u.displayName, email: u.email ?? null })
    .onConflictDoNothing();
  const [row] = await db.select().from(users).where(eq(users.authSubject, u.authSubject)).limit(1);
  if (!row) throw new Error('Could not create the user record.');
  return { id: row.id, displayName: row.displayName, email: row.email };
}
