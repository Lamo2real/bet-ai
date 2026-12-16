import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Bot, Info, UserPlus, Users } from 'lucide-react';
import { errorMessage } from '../../api/client';
import { personState, usePeople, useInvite, useRemovePerson, useResendInvite, useSetAccess, type Person, type PersonState } from '../../api/admin';
import { LiquidGlass } from '../../components/glass/LiquidGlass';
import { Button } from '../../components/ui/Button';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { Field } from '../../components/ui/Field';
import { EmptyState } from '../../components/ui/States';
import { StatusChip, type StatusTone } from '../../components/ui/StatusChip';
import { useToast } from '../../components/ui/Toast';
import { LinkButton, LoadingCards, PageStack, QueryError, Section } from '../../components/features/common/Page';
import { timeAgo } from '../../lib/format';
import { AdminGate } from './AdminGate';
import './admin.css';

const STATE: Record<PersonState, { label: string; tone: StatusTone; explain: string }> = {
  ADMIN: { label: 'Administrator', tone: 'accent', explain: 'The administrator. This sign-in cannot be changed here.' },
  ACTIVE: { label: 'Active', tone: 'positive', explain: 'Can sign in and use the app.' },
  INVITED: { label: 'Invite sent', tone: 'expected', explain: 'Has an email with a temporary password and has not signed in yet.' },
  OFF: { label: 'Turned off', tone: 'warning', explain: 'Cannot sign in. Their data is kept.' },
  REMOVING: {
    label: 'Removal not finished',
    tone: 'warning',
    explain: 'Their data was cleared but their sign-in is still there. Remove them again to finish.',
  },
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

type Pending = { kind: 'off' | 'remove'; person: Person } | null;

function PersonRow({ person, onAsk }: { person: Person; onAsk: (p: Pending) => void }) {
  const { toast } = useToast();
  const access = useSetAccess();
  const resend = useResendInvite();
  const state = personState(person);
  const info = STATE[state];
  const email = person.signIn.email ?? person.data?.displayName ?? 'No email';
  const protectedAccount = state === 'ADMIN';

  const turnOn = () =>
    access.mutate(
      { person, on: true },
      {
        onSuccess: () => toast({ title: `${email} is turned on`, tone: 'positive', statusLabel: 'Done' }),
        onError: (e) => toast({ title: 'Could not turn them on', description: errorMessage(e), tone: 'negative' }),
      },
    );
  const sendAgain = () =>
    resend.mutate(person.signIn.sub, {
      onSuccess: () => toast({ title: `Invite sent again to ${email}`, tone: 'positive', statusLabel: 'Sent' }),
      onError: (e) => toast({ title: 'Could not send the invite', description: errorMessage(e), tone: 'negative' }),
    });

  return (
    <li className="adm-row">
      <div className="adm-row__who">
        <p className="adm-row__email">{email}</p>
        <p className="adm-row__meta">{info.explain}</p>
        {person.data && state !== 'REMOVING' ? (
          <p className="adm-row__meta">
            {person.data.lastSeenAtUtc ? `Last here ${timeAgo(person.data.lastSeenAtUtc)}.` : 'Has not signed in yet.'}{' '}
            {plural(person.data.picksWaiting, 'waiting pick', 'waiting picks')}, {plural(person.data.bets, 'bet', 'bets')}.
          </p>
        ) : null}
      </div>
      <StatusChip tone={info.tone} label={info.label} size="sm" />
      <div className="adm-row__actions">
        {person.data && state !== 'REMOVING' ? (
          <Link className="btn btn--secondary btn--sm" to={`/admin/${person.data.id}`} aria-label={`Open ${email}`}>
            <span className="btn__label">Open</span>
          </Link>
        ) : null}
        {state === 'INVITED' ? (
          <Button size="sm" variant="secondary" onClick={sendAgain} loading={resend.isPending} aria-label={`Send invite again to ${email}`}>
            Send invite again
          </Button>
        ) : null}
        {state === 'OFF' ? (
          <Button size="sm" variant="secondary" onClick={turnOn} loading={access.isPending} aria-label={`Turn on ${email}`}>
            Turn on
          </Button>
        ) : null}
        {!protectedAccount && (state === 'ACTIVE' || state === 'INVITED') ? (
          <Button size="sm" variant="secondary" onClick={() => onAsk({ kind: 'off', person })} aria-label={`Turn off ${email}`}>
            Turn off
          </Button>
        ) : null}
        {!protectedAccount ? (
          <Button size="sm" variant="danger" onClick={() => onAsk({ kind: 'remove', person })} aria-label={`Remove ${email}`}>
            Remove
          </Button>
        ) : null}
      </div>
    </li>
  );
}

function AddPerson() {
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const invite = useInvite();
  const { toast } = useToast();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const value = email.trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value)) {
      setError('Enter an email address, for example name@example.com.');
      return;
    }
    setError(null);
    invite.mutate(value, {
      onSuccess: () => {
        setEmail('');
        toast({
          title: `Invite sent to ${value}`,
          description: 'They get an email with a temporary password.',
          tone: 'positive',
          statusLabel: 'Sent',
        });
      },
      onError: (err) => setError(errorMessage(err)),
    });
  };

  return (
    <LiquidGlass variant="card" className="f-panel adm-add">
      <form onSubmit={submit} noValidate className="adm-add__form">
        <Field
          label="Email address"
          hint="They get an email with a temporary password. They choose their own password and set up an authenticator app the first time they sign in."
          error={error}
        >
          {(props) => (
            <input
              {...props}
              className="adm-input"
              type="email"
              inputMode="email"
              autoComplete="off"
              placeholder="name@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          )}
        </Field>
        <Button type="submit" variant="primary" icon={<UserPlus aria-hidden="true" />} loading={invite.isPending}>
          Send invite
        </Button>
      </form>
    </LiquidGlass>
  );
}

function People() {
  const people = usePeople();
  const access = useSetAccess();
  const remove = useRemovePerson();
  const { toast } = useToast();
  const [pending, setPending] = useState<Pending>(null);

  if (people.isLoading) return <LoadingCards count={2} label="Loading people" />;
  if (people.isError) return <QueryError error={people.error} onRetry={() => people.refetch()} retrying={people.isFetching} />;
  const list = people.data ?? [];
  const email = pending?.person.signIn.email ?? 'this person';
  const close = () => setPending(null);

  const confirm = () => {
    if (!pending) return;
    const { kind, person } = pending;
    const done = () => {
      close();
      toast({
        title: kind === 'remove' ? `${email} was removed` : `${email} is turned off`,
        tone: 'positive',
        statusLabel: 'Done',
      });
    };
    const failed = (e: unknown) => {
      close();
      toast({ title: 'That did not finish', description: errorMessage(e), tone: 'negative' });
    };
    if (kind === 'remove') remove.mutate(person, { onSuccess: done, onError: failed });
    else access.mutate({ person, on: false }, { onSuccess: done, onError: failed });
  };

  return (
    <>
      {list.length === 0 ? (
        <EmptyState icon={<Users />} title="No one yet" description="Send an invite below to add the first person." />
      ) : (
        <LiquidGlass variant="card" className="f-panel">
          <ul className="adm-list">
            {list.map((p) => (
              <PersonRow key={p.signIn.sub} person={p} onAsk={setPending} />
            ))}
          </ul>
        </LiquidGlass>
      )}
      <ConfirmDialog
        open={pending?.kind === 'off'}
        title={`Turn off ${email}?`}
        description="They are signed out within a minute and cannot sign in. Their data is kept, and you can turn them on again."
        confirmLabel="Yes, turn off"
        tone="danger"
        busy={access.isPending}
        onConfirm={confirm}
        onCancel={close}
      />
      <ConfirmDialog
        open={pending?.kind === 'remove'}
        title={`Remove ${email}?`}
        description={
          <>
            Their sign-in is deleted and their name, email, settings and notifications are cleared. This cannot be undone.
            Their bets and the audit trail are kept, under the name &ldquo;Removed user&rdquo;, because money records are never erased.
          </>
        }
        confirmLabel="Yes, remove"
        tone="danger"
        busy={remove.isPending}
        onConfirm={confirm}
        onCancel={close}
      />
    </>
  );
}

export default function AdminPage() {
  return (
    <AdminGate>
      <PageStack>
        <Section
          title="People"
          description="Everyone who can sign in. Only you, the administrator, can add or remove people."
          id="people"
        >
          <People />
        </Section>
        <Section
          title="Add a person"
          description="Nobody can sign themselves up. A person exists only when you invite them."
          id="invite"
        >
          <AddPerson />
        </Section>
        <Section
          title="AI keys and limits"
          description="The AI provider keys for the AI analyst, and how many questions people may ask."
          id="ai"
          action={
            <LinkButton to="/admin/ai" icon={<Bot aria-hidden="true" />}>
              Open AI keys and limits
            </LinkButton>
          }
        >
          {null}
        </Section>
        <p className="adm-note">
          <Info aria-hidden="true" /> You can look at everyone&apos;s picks, bets and accounts, and switch STOP BETTING on for them. You can
          never accept a bet for someone, or change their money limits: those stay their own decision.
        </p>
      </PageStack>
    </AdminGate>
  );
}
