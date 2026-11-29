/**
 * Settings service: stored as jsonb per user, always validated with the core
 * Settings schema. Uses core mergeSettings, resetSection and defaultSettings.
 */
import { Settings, defaultSettings, mergeSettings, resetSection, settingsWarnings, type SettingsSection } from '@bet-ai/core';
import { eq } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { riskLimits, userSettings } from '../db/schema.js';
import { ApiHttpError, badRequest } from '../lib/errors.js';
import { newId } from '../lib/ids.js';
import { audit } from './audit.js';
import { notify } from './notifications.js';

export const LIVE_MODE_LOCKED_MESSAGE =
  'Real-money (LIVE) mode cannot be switched on yet. It stays off until a real bookmaker is connected and tested. Practice (PAPER) mode stays on.';

export async function getSettings(db: Db, userId: string): Promise<Settings> {
  const [row] = await db.select().from(userSettings).where(eq(userSettings.userId, userId)).limit(1);
  if (row) {
    const parsed = Settings.safeParse(row.settings);
    if (parsed.success) return parsed.data;
    // Stored settings are broken (should never happen): use safe defaults with STOP BETTING on.
    const safe = defaultSettings();
    safe.money.globalStop = true;
    return safe;
  }
  const defaults = defaultSettings();
  await db.insert(userSettings).values({ userId, settings: defaults, updatedAt: new Date() }).onConflictDoNothing();
  return defaults;
}

/** Write settings as they are (validated). Used by services and tests. */
export async function saveSettings(db: Db, userId: string, s: Settings, now: Date): Promise<void> {
  const value = Settings.parse(s);
  await db
    .insert(userSettings)
    .values({ userId, settings: value, updatedAt: now })
    .onConflictDoUpdate({ target: userSettings.userId, set: { settings: value, updatedAt: now } });
}

const LIMIT_KEYS = ['maxStakePerBet', 'maxOpenExposure', 'maxDailyLoss', 'maxBetsPerDay'] as const;

async function recordLimitChanges(db: Db, userId: string, before: Settings, after: Settings, now: Date): Promise<void> {
  for (const k of LIMIT_KEYS) {
    const a = String(before.money.limits[k]);
    const b = String(after.money.limits[k]);
    if (a !== b || before.money.currency !== after.money.currency) {
      await db.insert(riskLimits).values({
        id: newId(),
        userId,
        limitKey: k,
        value: b,
        currency: k === 'maxBetsPerDay' ? null : after.money.currency,
        effectiveFrom: now,
      });
    }
  }
}

function assertNotLive(s: Settings): void {
  if (s.money.mode === 'LIVE') {
    throw new ApiHttpError(400, 'VALIDATION_ERROR', LIVE_MODE_LOCKED_MESSAGE, [
      { path: 'money.mode', message: LIVE_MODE_LOCKED_MESSAGE },
    ]);
  }
}

export async function patchSettings(
  db: Db,
  userId: string,
  patch: unknown,
  now: Date,
): Promise<{ settings: Settings; warnings: { path: string; message: string }[] }> {
  if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) {
    throw badRequest('Send the settings you want to change as an object, for example {"picks": {"minConfidence": 70}}.');
  }
  return db.transaction(async (tx) => {
    const current = await getSettings(tx, userId);
    const next = mergeSettings(current, patch); // throws ZodError (400), nothing is saved
    assertNotLive(next);
    await saveSettings(tx, userId, next, now);
    await recordLimitChanges(tx, userId, current, next, now);
    await audit(tx, {
      userId,
      actor: userId,
      action: 'SETTINGS_UPDATED',
      entityType: 'user_settings',
      entityId: userId,
      detail: 'Settings were changed.',
      data: { patch: patch as Record<string, unknown> },
      at: now,
    });
    return { settings: next, warnings: settingsWarnings(next, current) };
  });
}

export async function resetSettingsSection(db: Db, userId: string, section: SettingsSection, now: Date): Promise<Settings> {
  return db.transaction(async (tx) => {
    const current = await getSettings(tx, userId);
    const next = resetSection(current, section);
    await saveSettings(tx, userId, next, now);
    await recordLimitChanges(tx, userId, current, next, now);
    await audit(tx, {
      userId,
      actor: userId,
      action: 'SETTINGS_RESET',
      entityType: 'user_settings',
      entityId: userId,
      detail: `The "${section}" settings were reset to safe values.`,
      data: { section },
      at: now,
    });
    return next;
  });
}

export async function setGlobalStop(db: Db, userId: string, stopped: boolean, now: Date): Promise<Settings> {
  return db.transaction(async (tx) => {
    const current = await getSettings(tx, userId);
    const next = Settings.parse({ ...current, money: { ...current.money, globalStop: stopped } });
    await saveSettings(tx, userId, next, now);
    await audit(tx, {
      userId,
      actor: userId,
      action: stopped ? 'GLOBAL_STOP_ON' : 'GLOBAL_STOP_OFF',
      entityType: 'user_settings',
      entityId: userId,
      detail: stopped
        ? 'STOP BETTING was switched on. No new bets can be placed.'
        : 'STOP BETTING was switched off. Bets are allowed again.',
      at: now,
    });
    await notify(tx, {
      userId,
      kind: 'RISK_LIMIT',
      title: stopped ? 'Betting is stopped' : 'Betting is allowed again',
      body: stopped
        ? 'You switched on STOP BETTING. No new bets will be placed until you switch it off.'
        : 'You switched off STOP BETTING. Bets you accept can be placed again.',
      link: '/settings',
      at: now,
    });
    return next;
  });
}
