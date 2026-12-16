/**
 * Administrator: AI provider keys and the AI analyst limits (ADR 0020).
 * A key is typed once and sent to the AI keys function, which stores it in Secrets Manager.
 * It is never shown again: this page only ever knows "set (ending 1234)" or "not set".
 */
import { useState, type FormEvent } from 'react';
import { ArrowLeft, KeyRound, Trash2 } from 'lucide-react';
import { errorMessage } from '../../api/client';
import {
  useAiKeys,
  useAiLimits,
  useChangeAiLimits,
  useClearAiKey,
  useSaveAiKey,
  type AiKeyStatus,
  type AiProviderKey,
} from '../../api/ai';
import { useMetaState } from '../../api/meta';
import { LiquidGlass } from '../../components/glass/LiquidGlass';
import { Button } from '../../components/ui/Button';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { Field } from '../../components/ui/Field';
import { StatusChip } from '../../components/ui/StatusChip';
import { useToast } from '../../components/ui/Toast';
import { LinkButton, LoadingCards, PageStack, QueryError, Section } from '../../components/features/common/Page';
import { aiModelName } from '../../lib/aiModels';
import { timeAgo } from '../../lib/format';
import { AdminGate } from './AdminGate';
import './admin.css';

/** Tokens as rough words (about 3 words per 4 tokens), for people who do not know what a token is. */
export function wordsOfText(tokens: number): string {
  const words = Math.round((tokens * 3) / 4);
  if (words < 1000) return `${words} words`;
  return `${Math.round(words / 1000)} thousand words`;
}

export function keyStatusText(k: Pick<AiKeyStatus, 'set' | 'last4'> | undefined): string {
  if (!k?.set) return 'Not set';
  return k.last4 ? `Set (ending ${k.last4})` : 'Set';
}

function KeyCard({ provider, name, status }: { provider: AiProviderKey; name: string; status: AiKeyStatus | undefined }) {
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const save = useSaveAiKey();
  const clear = useClearAiKey();
  const { toast } = useToast();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const key = value.trim();
    if (key.length < 20) {
      setError('Paste the whole key. It is usually more than 20 characters long.');
      return;
    }
    setError(null);
    save.mutate(
      { provider, key },
      {
        onSuccess: (v) => {
          setValue('');
          toast({ title: `${name} key saved`, description: keyStatusText(v), tone: 'positive', statusLabel: 'Saved' });
        },
        onError: (err) => setError(errorMessage(err)),
        onSettled: () => setValue(''),
      },
    );
  };

  return (
    <LiquidGlass variant="card" className="f-panel adm-ai-key">
      <div className="adm-ai-key__head">
        <h3 className="adm-ai-key__name">{name}</h3>
        <StatusChip tone={status?.set ? 'positive' : 'neutral'} label={keyStatusText(status)} size="sm" />
        {status?.set && status.updatedAtUtc ? <span className="muted adm-ai-key__changed">Changed {timeAgo(status.updatedAtUtc, new Date())}</span> : null}
      </div>
      <form onSubmit={submit} noValidate className="adm-add__form">
        <Field
          label={status?.set ? `New ${name} key` : `${name} key`}
          hint="Paste the key from the provider's website. It is stored encrypted and never shown again, not even to you."
          error={error}
        >
          {(props) => (
            <input
              {...props}
              className="adm-input"
              type="password"
              autoComplete="new-password"
              data-1p-ignore=""
              data-lpignore="true"
              spellCheck={false}
              placeholder={status?.set ? 'Paste a new key to replace it' : 'Paste the key'}
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          )}
        </Field>
        <div className="adm-ai-key__actions">
          <Button type="submit" variant="primary" icon={<KeyRound aria-hidden="true" />} loading={save.isPending} loadingLabel="Saving">
            Save key
          </Button>
          {status?.set ? (
            <Button variant="ghost" icon={<Trash2 aria-hidden="true" />} onClick={() => setConfirming(true)}>
              Remove key
            </Button>
          ) : null}
        </div>
      </form>
      <ConfirmDialog
        open={confirming}
        title={`Remove the ${name} key?`}
        description="People who chose a model from this provider will see that no key is set. You can add a key again any time."
        confirmLabel="Yes, remove the key"
        tone="danger"
        busy={clear.isPending}
        busyLabel="Removing"
        onCancel={() => setConfirming(false)}
        onConfirm={() =>
          clear.mutate(provider, {
            onSuccess: () => toast({ title: `${name} key removed`, tone: 'neutral', statusLabel: 'Removed' }),
            onError: (err) => toast({ title: 'The key was not removed', description: errorMessage(err), tone: 'negative', statusLabel: 'Failed' }),
            onSettled: () => setConfirming(false),
          })
        }
      />
    </LiquidGlass>
  );
}

function Keys() {
  const { meta, error, refetch, isFetching } = useMetaState();
  const keys = useAiKeys();
  if (!meta && error) return <QueryError error={error} onRetry={refetch} retrying={isFetching} />;
  if (!meta || keys.isLoading) return <LoadingCards count={2} label="Loading AI keys" />;
  if (keys.isError) return <QueryError error={keys.error} onRetry={() => keys.refetch()} retrying={keys.isFetching} />;
  return (
    <div className="adm-ai-keys" data-whatsnew="ai-keys">
      {meta.aiProviders.map((p) => (
        <KeyCard key={p.key} provider={p.key} name={p.name} status={keys.data?.find((k) => k.provider === p.key)} />
      ))}
    </div>
  );
}

function Limits() {
  const limits = useAiLimits();
  const change = useChangeAiLimits();
  const { toast } = useToast();
  const [daily, setDaily] = useState<string | null>(null);
  const [monthly, setMonthly] = useState<string | null>(null);
  const [dailyError, setDailyError] = useState<string | null>(null);
  const [monthlyError, setMonthlyError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  if (limits.isLoading) return <LoadingCards count={1} label="Loading AI limits" />;
  if (limits.isError || !limits.data) return <QueryError error={limits.error} onRetry={() => limits.refetch()} retrying={limits.isFetching} />;
  const l = limits.data;
  const d = daily ?? String(l.dailyPerPerson);
  const m = monthly ?? String(l.monthlyTotal);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const dn = Number(d);
    const mn = Number(m);
    const de = d.trim() !== '' && Number.isInteger(dn) && dn >= 0 && dn <= 500 ? null : 'Use a whole number from 0 to 500.';
    const me = m.trim() !== '' && Number.isInteger(mn) && mn >= 0 && mn <= 100000 ? null : 'Use a whole number from 0 to 100000.';
    setDailyError(de);
    setMonthlyError(me);
    setFormError(null);
    if (de || me) return;
    change.mutate(
      { dailyPerPerson: dn, monthlyTotal: mn },
      {
        onSuccess: () => {
          setDaily(null);
          setMonthly(null);
          toast({ title: 'AI limits saved', tone: 'positive', statusLabel: 'Saved' });
        },
        onError: (err) => setFormError(errorMessage(err)),
      },
    );
  };

  return (
    <LiquidGlass variant="card" className="f-panel">
      <p>
        Used today: {l.usedToday}. Used this month: {l.usedThisMonth} of {l.monthlyTotal}.
      </p>
      {l.byModelThisMonth.length > 0 ? (
        <ul className="adm-ai-usage">
          {l.byModelThisMonth.map((u) => (
            <li key={u.modelId}>
              {aiModelName(u.modelId)}: {u.requests} {u.requests === 1 ? 'question' : 'questions'}, about {wordsOfText(u.inputTokens + u.outputTokens)} of text ({u.inputTokens + u.outputTokens} tokens)
            </li>
          ))}
        </ul>
      ) : null}
      <form onSubmit={submit} noValidate className="adm-add__form">
        <Field label="Questions per person per day" hint="0 means nobody can ask. A reused recent read does not count." error={dailyError}>
          {(props) => (
            <input {...props} className="adm-input" type="number" inputMode="numeric" min={0} max={500} value={d} onChange={(e) => setDaily(e.target.value)} />
          )}
        </Field>
        <Field label="Questions per month, everyone together" hint="Keeps the provider bill small. Counted per calendar month in UTC." error={monthlyError}>
          {(props) => (
            <input {...props} className="adm-input" type="number" inputMode="numeric" min={0} max={100000} value={m} onChange={(e) => setMonthly(e.target.value)} />
          )}
        </Field>
        {formError ? (
          <p role="alert" className="field__error">
            {formError}
          </p>
        ) : null}
        <Button type="submit" variant="primary" loading={change.isPending} loadingLabel="Saving">
          Save limits
        </Button>
      </form>
    </LiquidGlass>
  );
}

export default function AdminAiPage() {
  return (
    <AdminGate>
      <PageStack>
        <LinkButton to="/admin" variant="ghost" icon={<ArrowLeft aria-hidden="true" />} className="detail-back">
          Back to people
        </LinkButton>
        <Section
          title="AI provider keys"
          description="Add a key for each provider whose models people may choose. Without a key, those models answer that no key is set."
          id="ai-keys"
        >
          <Keys />
        </Section>
        <Section title="AI limits" description="How many AI questions are allowed. When a limit is reached, people see a plain message." id="ai-limits">
          <Limits />
        </Section>
        <p className="adm-note">
          The AI only writes words about a pick. It cannot accept, reject or place a bet, and it never sees anyone&apos;s money or account.
        </p>
      </PageStack>
    </AdminGate>
  );
}
