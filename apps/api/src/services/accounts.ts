/** GET /v1/accounts: bookmaker accounts (DEMO ones are fictional) and what each can do. */
import { BookmakerAccount, Capability } from '@bet-ai/core';
import { asc, eq, inArray } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { bookmakerAccounts, bookmakerCapabilities, dataProviders } from '../db/schema.js';
import { isoOrNull } from '../lib/time.js';
import { latestWalletState } from './bets.js';

const CAPABILITY_ORDER = Capability.options;

export async function capabilitiesByProvider(db: Db, providerIds: string[]): Promise<Map<string, BookmakerAccount['capabilities']>> {
  const out = new Map<string, BookmakerAccount['capabilities']>();
  if (providerIds.length === 0) return out;
  const rows = await db.select().from(bookmakerCapabilities).where(inArray(bookmakerCapabilities.providerId, [...new Set(providerIds)]));
  for (const r of rows) {
    const parsed = Capability.safeParse(r.capability);
    if (!parsed.success) continue;
    const list = out.get(r.providerId) ?? [];
    list.push({ capability: parsed.data, status: r.status });
    out.set(r.providerId, list);
  }
  for (const list of out.values()) list.sort((a, b) => CAPABILITY_ORDER.indexOf(a.capability) - CAPABILITY_ORDER.indexOf(b.capability));
  return out;
}

export async function listAccounts(db: Db, userId: string): Promise<BookmakerAccount[]> {
  const rows = await db
    .select({ a: bookmakerAccounts, provider: dataProviders })
    .from(bookmakerAccounts)
    .innerJoin(dataProviders, eq(dataProviders.id, bookmakerAccounts.providerId))
    .where(eq(bookmakerAccounts.userId, userId))
    .orderBy(asc(bookmakerAccounts.createdAt), asc(bookmakerAccounts.displayName));
  const caps = await capabilitiesByProvider(db, rows.map((r) => r.provider.id));
  const out: BookmakerAccount[] = [];
  for (const { a, provider } of rows) {
    const w = await latestWalletState(db, a.id);
    out.push(
      BookmakerAccount.parse({
        id: a.id,
        provider: provider.name,
        displayName: a.displayName,
        connection: a.connection,
        currency: a.currency,
        balance: w ? { amount: w.balance, currency: w.currency } : null,
        availableBalance: w ? { amount: w.available, currency: w.currency } : null,
        openExposure: w ? { amount: w.openExposure, currency: w.currency } : null,
        balanceAtUtc: isoOrNull(w?.at ?? null),
        capabilities: caps.get(provider.id) ?? [],
        dataSource: a.dataSource,
      }),
    );
  }
  return out;
}
