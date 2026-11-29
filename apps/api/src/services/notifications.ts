/** In-app notifications. Never put secrets or account details in title or body. */
import { Notification } from '@bet-ai/core';
import { and, desc, eq } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { notifications } from '../db/schema.js';
import { notFound } from '../lib/errors.js';
import { newId } from '../lib/ids.js';
import { iso } from '../lib/time.js';

export type NotificationKind = Notification['kind'];

export async function notify(
  db: Db,
  n: { userId: string; kind: NotificationKind; title: string; body: string; link?: string | null; at: Date },
): Promise<void> {
  await db.insert(notifications).values({
    id: newId(),
    userId: n.userId,
    kind: n.kind,
    title: n.title,
    body: n.body,
    link: n.link ?? null,
    createdAt: n.at,
    readAt: null,
  });
}

function toApi(r: typeof notifications.$inferSelect): Notification {
  return Notification.parse({
    id: r.id,
    kind: r.kind,
    title: r.title,
    body: r.body,
    createdAtUtc: iso(r.createdAt),
    read: r.readAt !== null,
    link: r.link,
  });
}

export async function listNotifications(db: Db, userId: string): Promise<Notification[]> {
  const rows = await db
    .select()
    .from(notifications)
    .where(eq(notifications.userId, userId))
    .orderBy(desc(notifications.createdAt))
    .limit(200);
  return rows.map(toApi);
}

export async function markNotificationRead(db: Db, userId: string, id: string, now: Date): Promise<Notification> {
  const [row] = await db
    .update(notifications)
    .set({ readAt: now })
    .where(and(eq(notifications.id, id), eq(notifications.userId, userId)))
    .returning();
  if (!row) throw notFound('notification');
  return toApi(row);
}
