/** Append-only audit trail: who approved what, when, at which odds, and what came back. */
import type { Db } from '../db/client.js';
import { auditEvents } from '../db/schema.js';
import { newId } from '../lib/ids.js';

export interface AuditInput {
  userId: string | null;
  actor: string;
  action: string;
  entityType?: string;
  entityId?: string;
  detail: string;
  data?: Record<string, unknown>;
  at: Date;
}

export async function audit(db: Db, e: AuditInput): Promise<void> {
  await db.insert(auditEvents).values({
    id: newId(),
    userId: e.userId,
    actor: e.actor,
    action: e.action,
    entityType: e.entityType ?? null,
    entityId: e.entityId ?? null,
    detail: e.detail,
    data: e.data ?? null,
    at: e.at,
  });
}
