/**
 * The settings editor: one place that turns "the user changed a leaf" into a
 * safe save.
 *
 * 1. validate (plain words, shown inline by the leaf)
 * 2. danger check: core SAFE_LIMIT_WARNINGS for that path, plus leaf.extraDanger
 *    -> ConfirmDialog with the exact consequence; Cancel puts the old value back
 * 3. save: PATCH /v1/settings (useUpdateSettings, optimistic) or POST /v1/stop
 *    for the STOP BETTING switch
 * 4. per-leaf status (Saving and Saved by the title, 'Not saved: reason' under the control) and an Undo toast
 *
 * Debouncing of typing and dragging lives in the controls; they call
 * `request` once the user pauses.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { getMeta } from '../../api/meta';
import type { Settings } from '../../api/types';
import { settingsWarnings } from '../../lib/safeLimits';
import { errorMessage } from '../../api/client';
import { deepMerge, queryKeys, useGlobalStop, useUpdateSettings } from '../../api/hooks';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { useToast } from '../ui/Toast';
import { getAt, patchFor, patchForMany, sameValue, setAt } from './paths';
import type { Branch, DangerPrompt, Leaf, LeafContext } from './tree';

export type LeafStatus = { state: 'saving' } | { state: 'saved' } | { state: 'error'; message: string };

interface Pending {
  kind: 'leaf';
  leaf: Leaf;
  value: unknown;
  prev: unknown;
  prompt: DangerPrompt;
  undo: boolean;
}

interface PendingReset {
  kind: 'reset';
  branch: Branch;
}

export interface EditorValue {
  settings: Settings;
  ctx: LeafContext;
  /** True while settings could not be loaded: controls are shown but locked. */
  readOnly: boolean;
  /** Ask to change a leaf. May open a confirmation first. */
  request: (leaf: Leaf, value: unknown, opts?: { undo?: boolean }) => void;
  /** Show a change instantly without saving yet (appearance while dragging). */
  preview: (leaf: Leaf, value: unknown) => void;
  status: (leafId: string) => LeafStatus | undefined;
  /** Bumped when a change is cancelled, so controls drop their draft. */
  revision: (leafId: string) => number;
  requestReset: (branch: Branch) => void;
}

const EditorContext = createContext<EditorValue | null>(null);

export function useEditor(): EditorValue {
  const ctx = useContext(EditorContext);
  if (!ctx) throw new Error('useEditor must be used inside <SettingsEditorProvider>');
  return ctx;
}

/** The confirmation needed before saving `value` into `leaf`, or null. */
export function dangerFor(leaf: Leaf, value: unknown, current: Settings): DangerPrompt | null {
  const next = setAt(current, leaf.path, value);
  const extra = leaf.extraDanger?.(next, current) ?? null;
  if (extra) return extra;
  const core = settingsWarnings(getMeta().safeLimitRules, next, current).filter((w) => w.path === leaf.path);
  if (core.length === 0) return null;
  return {
    title: leaf.dangerTitle ?? `Change "${leaf.title}"?`,
    message: core.map((w) => w.message).join(' '),
    confirmLabel: leaf.dangerConfirm ?? 'Yes, change it',
  };
}

/** Safe default values for every leaf in a branch (STOP BETTING is never reset). */
export function branchDefaults(branch: Branch): [string, unknown][] {
  return branch.leaves.filter((l) => l.path !== 'money.globalStop').map((l) => [l.path, structuredClone(getAt(getMeta().defaultSettings, l.path))]);
}

const SAVED_VISIBLE_MS = 4000;

export function SettingsEditorProvider({
  settings,
  ctx,
  readOnly,
  children,
}: {
  settings: Settings;
  ctx: LeafContext;
  readOnly: boolean;
  children: ReactNode;
}) {
  const qc = useQueryClient();
  const update = useUpdateSettings();
  const stop = useGlobalStop();
  const { toast } = useToast();
  const [statuses, setStatuses] = useState<Record<string, LeafStatus>>({});
  const [revisions, setRevisions] = useState<Record<string, number>>({});
  const [pending, setPending] = useState<Pending | PendingReset | null>(null);
  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  // The saved value of each leaf that is showing a preview (by path). The preview is written into the
  // settings cache, so the cache alone cannot tell what was there before.
  const savedRef = useRef(new Map<string, unknown>());

  useEffect(() => {
    const t = timers.current;
    return () => Object.values(t).forEach(clearTimeout);
  }, []);

  const setStatus = useCallback((id: string, st: LeafStatus | undefined) => {
    clearTimeout(timers.current[id]);
    setStatuses((m) => {
      const next = { ...m };
      if (st) next[id] = st;
      else delete next[id];
      return next;
    });
    if (st?.state === 'saved') timers.current[id] = setTimeout(() => setStatus(id, undefined), SAVED_VISIBLE_MS);
  }, []);

  const bumpRevision = useCallback((id: string) => setRevisions((r) => ({ ...r, [id]: (r[id] ?? 0) + 1 })), []);

  // `request` is referenced by the Undo action, so keep a ref to the latest.
  const requestRef = useRef<EditorValue['request']>(() => {});

  const save = useCallback(
    (leaf: Leaf, value: unknown, prev: unknown, undo: boolean) => {
      setStatus(leaf.id, { state: 'saving' });
      const after = setAt(settingsRef.current, leaf.path, value);
      const onSuccess = () => {
        setStatus(leaf.id, { state: 'saved' });
        toast({
          title: undo ? `Undone: ${leaf.title}` : `Saved: ${leaf.title}`,
          description: leaf.fruit(value, after),
          statusLabel: undo ? 'Undone' : 'Saved',
          tone: 'positive',
          action: undo ? undefined : { label: 'Undo', onClick: () => requestRef.current(leaf, prev, { undo: true }) },
        });
      };
      const onError = (err: unknown) => {
        // The rollback of a previewed leaf lands on the preview, so put the saved value back.
        const cur = qc.getQueryData<Settings>(queryKeys.settings);
        if (leaf.preview && cur) qc.setQueryData<Settings>(queryKeys.settings, deepMerge<Settings>(cur, patchFor(leaf.path, prev)));
        setStatus(leaf.id, { state: 'error', message: errorMessage(err) });
        bumpRevision(leaf.id);
      };
      if (leaf.control.type === 'stop') stop.mutate(Boolean(value), { onSuccess, onError });
      else update.mutate(patchFor(leaf.path, value), { onSuccess, onError });
    },
    [bumpRevision, qc, setStatus, stop, toast, update],
  );

  const request = useCallback<EditorValue['request']>(
    (leaf, value, opts) => {
      if (readOnly) return;
      const previewed = savedRef.current.has(leaf.path);
      const prev = previewed ? savedRef.current.get(leaf.path) : getAt(settingsRef.current, leaf.path);
      const current = previewed ? setAt(settingsRef.current, leaf.path, prev) : settingsRef.current;
      if (sameValue(prev, value)) {
        savedRef.current.delete(leaf.path);
        return;
      }
      if (leaf.validate?.(value, current)) return;
      savedRef.current.delete(leaf.path);
      const prompt = dangerFor(leaf, value, current);
      if (prompt) {
        setPending({ kind: 'leaf', leaf, value, prev, prompt, undo: Boolean(opts?.undo) });
        return;
      }
      save(leaf, value, prev, Boolean(opts?.undo));
    },
    [readOnly, save],
  );
  requestRef.current = request;

  const preview = useCallback(
    (leaf: Leaf, value: unknown) => {
      if (readOnly) return;
      const cur = qc.getQueryData<Settings>(queryKeys.settings);
      if (!cur) return;
      if (!savedRef.current.has(leaf.path)) savedRef.current.set(leaf.path, getAt(cur, leaf.path));
      qc.setQueryData<Settings>(queryKeys.settings, deepMerge<Settings>(cur, patchFor(leaf.path, value)));
    },
    [qc, readOnly],
  );

  const doReset = useCallback(
    (branch: Branch) => {
      const current = settingsRef.current;
      const entries = branchDefaults(branch);
      const before = entries.map(([p]) => [p, structuredClone(getAt(current, p))] as [string, unknown]);
      branch.leaves.forEach((l) => setStatus(l.id, { state: 'saving' }));
      update.mutate(patchForMany(entries), {
        onSuccess: () => {
          branch.leaves.forEach((l) => {
            setStatus(l.id, { state: 'saved' });
            bumpRevision(l.id);
          });
          toast({
            title: `Reset: ${branch.title}`,
            description: 'Back to the safe starting values.',
            statusLabel: 'Saved',
            tone: 'positive',
            action: {
              label: 'Undo',
              // Puts back values the user had already chosen (and confirmed) before.
              onClick: () =>
                update.mutate(patchForMany(before), {
                  onSuccess: () => branch.leaves.forEach((l) => bumpRevision(l.id)),
                  onError: (err) =>
                    toast({ title: `Couldn't undo: Reset ${branch.title}`, description: errorMessage(err), tone: 'negative' }),
                }),
            },
          });
        },
        onError: (err) => branch.leaves.forEach((l) => setStatus(l.id, { state: 'error', message: errorMessage(err) })),
      });
    },
    [bumpRevision, setStatus, toast, update],
  );

  const value = useMemo<EditorValue>(
    () => ({
      settings,
      ctx,
      readOnly,
      request,
      preview,
      status: (id) => statuses[id],
      revision: (id) => revisions[id] ?? 0,
      requestReset: (branch) => {
        if (!readOnly) setPending({ kind: 'reset', branch });
      },
    }),
    [settings, ctx, readOnly, request, preview, statuses, revisions],
  );

  const cancel = () => {
    if (pending?.kind === 'leaf') {
      // Put back anything previewed and drop the control's draft.
      if (pending.leaf.preview) preview(pending.leaf, pending.prev);
      savedRef.current.delete(pending.leaf.path);
      bumpRevision(pending.leaf.id);
    }
    setPending(null);
  };

  const confirm = () => {
    if (!pending) return;
    if (pending.kind === 'leaf') save(pending.leaf, pending.value, pending.prev, pending.undo);
    else doReset(pending.branch);
    setPending(null);
  };

  const dialog = (() => {
    if (!pending) return null;
    if (pending.kind === 'reset') {
      const changes = branchDefaults(pending.branch)
        .map(([path, v]) => {
          const l = pending.branch.leaves.find((x) => x.path === path);
          const now = getAt(settings, path);
          if (!l || sameValue(now, v)) return null;
          return { title: l.title, from: l.summary(now, settings), to: l.summary(v, setAt(settings, path, v)) };
        })
        .filter((x): x is { title: string; from: string; to: string } => x !== null);
      return {
        title: `Reset "${pending.branch.title}" to safe values?`,
        description:
          changes.length === 0
            ? 'Everything here already has its safe starting value. Nothing will change.'
            : 'These settings go back to the safe starting values:',
        details: changes.length ? <ChangeList items={changes} /> : undefined,
        confirmLabel: 'Yes, reset them',
        tone: 'primary' as const,
      };
    }
    const { leaf, value: v, prev, prompt } = pending;
    const after = setAt(settings, leaf.path, v);
    return {
      title: prompt.title,
      description: prompt.message,
      details: <ChangeList items={[{ title: leaf.title, from: leaf.summary(prev, settings), to: leaf.summary(v, after) }]} />,
      confirmLabel: prompt.confirmLabel,
      tone: 'danger' as const,
    };
  })();

  return (
    <EditorContext.Provider value={value}>
      {children}
      <ConfirmDialog
        open={dialog !== null}
        title={dialog?.title ?? ''}
        description={dialog?.description ?? ''}
        details={dialog?.details}
        confirmLabel={dialog?.confirmLabel ?? 'Yes'}
        cancelLabel="No, keep it as it is"
        tone={dialog?.tone}
        onConfirm={confirm}
        onCancel={cancel}
      />
    </EditorContext.Provider>
  );
}

function ChangeList({ items }: { items: { title: string; from: string; to: string }[] }) {
  return (
    <dl className="st-changes">
      {items.map((c) => (
        <div key={c.title} className="st-changes__row">
          <dt>{c.title}</dt>
          <dd>
            <span className="st-changes__from">Now: {c.from}</span>
            <span className="st-changes__to">After: {c.to}</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}
