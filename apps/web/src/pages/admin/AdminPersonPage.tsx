import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ChevronLeft, Mail, OctagonX, Pencil, Power, Trash2 } from 'lucide-react';
import { errorMessage } from '../../api/client';
import {
  personName,
  personState,
  useDeletePersonNotification,
  useRemovePerson,
  useRenamePerson,
  useResendInvite,
  useSetAccess,
  usePeople,
  type Person as PersonRow,
  usePersonAccounts,
  usePersonBets,
  usePersonNotifications,
  usePersonPicks,
  usePersonSettings,
  useStopPersonBetting,
} from '../../api/admin';
import { LiquidGlass } from '../../components/glass/LiquidGlass';
import { Button } from '../../components/ui/Button';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { EmptyState } from '../../components/ui/States';
import { StatusChip, type StatusTone } from '../../components/ui/StatusChip';
import { BET_STATE_INFO } from '../../components/features/common/labels';
import { Info } from 'lucide-react';
import { useToast } from '../../components/ui/Toast';
import { Fact, LoadingCards, PageStack, QueryError, Section } from '../../components/features/common/Page';
import { formatMoney, formatOdds, timeAgo } from '../../lib/format';
import { Field } from '../../components/ui/Field';
import { AdminGate } from './AdminGate';
import { Avatar, STATE, nameProblem } from './peopleUi';
import './admin.css';

/** Status words for the administrator, who reads someone else's records (so never "You said yes"). */
const PICK_WORDS: Record<string, { label: string; tone: StatusTone }> = {
  AWAITING_USER: { label: 'Waiting for them', tone: 'neutral' },
  ACCEPTED: { label: 'They said yes', tone: 'positive' },
  REJECTED: { label: 'They skipped it', tone: 'neutral' },
  EXPIRED: { label: 'Expired', tone: 'neutral' },
  INVALIDATED: { label: 'No longer valid', tone: 'warning' },
};

const BET_WORDS: Record<string, { label: string; tone: StatusTone }> = {
  ...BET_STATE_INFO,
  ACCEPTED_BY_USER: { label: 'They said yes', tone: 'info' },
  AWAITING_USER: { label: 'Needs their OK', tone: 'warning' },
};

const SHOWN = 50;

/** "Showing the newest 50 of 120" when a list is cut, so a long list never looks complete when it is not. */
function CutNote({ total }: { total: number }) {
  return total > SHOWN ? <p className="adm-row__meta adm-cut">Showing the newest {SHOWN} of {total}.</p> : null;
}

interface ListLike<T> {
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  isFetching: boolean;
  refetch: () => unknown;
  data?: T[];
}

/** Loading, error and empty states shared by every list on this page. */
function Rows<T>({ q, empty, children }: { q: ListLike<T>; empty: string; children: (items: T[]) => ReactNode }) {
  if (q.isLoading) return <LoadingCards count={1} height="4rem" label="Loading" />;
  if (q.isError) return <QueryError error={q.error} onRetry={() => q.refetch()} retrying={q.isFetching} />;
  const items = q.data ?? [];
  if (items.length === 0) return <EmptyState title={empty} bare />;
  return <LiquidGlass variant="card" className="f-panel">{children(items)}</LiquidGlass>;
}

function Notifications({ id, email }: { id: string; email: string }) {
  const q = usePersonNotifications(id);
  const del = useDeletePersonNotification(id);
  const { toast } = useToast();
  const [asking, setAsking] = useState<{ id: string; title: string } | null>(null);
  const list: ListLike<NonNullable<typeof q.data>['notifications'][number]> = { ...q, data: q.data?.notifications };

  const confirm = () => {
    if (!asking) return;
    del.mutate(asking.id, {
      onSuccess: () => toast({ title: 'Notification deleted', tone: 'positive', statusLabel: 'Done' }),
      onError: (e) => toast({ title: 'Could not delete it', description: errorMessage(e), tone: 'negative' }),
      onSettled: () => setAsking(null),
    });
  };

  return (
    <>
      <Rows q={list} empty="No notifications">
        {(items) => (
          <ul className="adm-list">
            {items.map((n) => (
              <li key={n.id} className="adm-row">
                <div className="adm-row__who">
                  <p className="adm-row__email">{n.title}</p>
                  <p className="adm-row__meta">
                    {n.body} {timeAgo(n.createdAtUtc)}.
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<Trash2 aria-hidden="true" />}
                  aria-label={`Delete the notification: ${n.title}`}
                  onClick={() => setAsking({ id: n.id, title: n.title })}
                >
                  Delete
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Rows>
      <ConfirmDialog
        open={asking !== null}
        title="Delete this notification?"
        description={`"${asking?.title ?? ''}" is deleted for ${email}. This cannot be undone.`}
        confirmLabel="Yes, delete it"
        tone="danger"
        busy={del.isPending}
        onConfirm={confirm}
        onCancel={() => setAsking(null)}
      />
    </>
  );
}

/** The name with a Rename button. Saving shows the new name at once and puts the old one back if it fails. */
function NameEditor({ person }: { person: PersonRow }) {
  const rename = useRenamePerson();
  const { toast } = useToast();
  const name = personName(person);
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(name);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const edit = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  const locked = personState(person) === 'ADMIN';

  useEffect(() => {
    if (editing) input.current?.select();
    else if (wasEditing.current) edit.current?.focus();
    wasEditing.current = editing;
  }, [editing]);

  const save = (e: FormEvent) => {
    e.preventDefault();
    const clean = value.trim().replace(/\s+/g, ' ');
    const problem = nameProblem(clean);
    if (problem) return setError(problem);
    if (clean === name) return setEditing(false);
    setError(null);
    setEditing(false);
    rename.mutate(
      { person, name: clean },
      {
        onSuccess: () => toast({ title: `Renamed to ${clean}`, tone: 'positive', statusLabel: 'Done' }),
        onError: (err) => toast({ title: `Could not rename ${name}`, description: errorMessage(err), tone: 'negative' }),
      },
    );
  };

  if (editing) {
    return (
      <form className="adm-rename" onSubmit={save} noValidate aria-label="Change the name">
        <Field label="Name" error={error} liveError>
          {(p) => (
            <input
              {...p}
              ref={input}
              className="adm-input"
              value={value}
              maxLength={80}
              autoComplete="off"
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setEditing(false);
              }}
            />
          )}
        </Field>
        <div className="adm-rename__actions">
          <Button type="submit" variant="primary" size="sm">
            Save name
          </Button>
          <Button size="sm" onClick={() => setEditing(false)}>
            Cancel
          </Button>
        </div>
      </form>
    );
  }
  return (
    <div className="adm-name">
      <h2 className="adm-summary__name">{name}</h2>
      {locked ? null : (
        <Button
          ref={edit}
          size="sm"
          variant="ghost"
          icon={<Pencil aria-hidden="true" />}
          aria-label={`Rename ${name}`}
          onClick={() => {
            setValue(name);
            setError(null);
            setEditing(true);
          }}
        >
          Rename
        </Button>
      )}
    </div>
  );
}

type Asking = 'off' | 'delete' | null;

/** Turn off or on, send the welcome email again, delete. Each says plainly what happens. */
function Actions({ person, onDeleted }: { person: PersonRow; onDeleted: (name: string) => void }) {
  const state = personState(person);
  const name = personName(person);
  const access = useSetAccess();
  const resend = useResendInvite();
  const remove = useRemovePerson();
  const { toast } = useToast();
  const [asking, setAsking] = useState<Asking>(null);
  if (state === 'ADMIN') return null;

  const fail = (title: string) => (e: unknown) => toast({ title, description: errorMessage(e), tone: 'negative' });
  const turnOn = () =>
    access.mutate(
      { person, on: true },
      { onSuccess: () => toast({ title: `${name} is turned on`, tone: 'positive', statusLabel: 'Done' }), onError: fail('Could not turn them on') },
    );
  const turnOff = () =>
    access.mutate(
      { person, on: false },
      {
        onSuccess: () => toast({ title: `${name} is turned off`, tone: 'positive', statusLabel: 'Done' }),
        onError: fail('Could not turn them off'),
        onSettled: () => setAsking(null),
      },
    );
  const sendAgain = () =>
    resend.mutate(person.signIn.sub, {
      onSuccess: () => toast({ title: `Welcome email sent again to ${name}`, tone: 'positive', statusLabel: 'Sent' }),
      onError: fail('Could not send the email'),
    });
  // The page (not this panel) goes back to the list: this panel disappears as soon as the person does.
  const doDelete = async () => {
    try {
      await remove.mutateAsync(person);
      setAsking(null);
      onDeleted(name);
    } catch (e) {
      setAsking(null);
      fail('That did not finish. Press Delete again to finish it.')(e);
    }
  };

  return (
    <>
      <LiquidGlass variant="card" className="f-panel adm-actions">
        <h3 className="adm-actions__title">Manage {name}</h3>
        <ul className="adm-actions__list">
          {state === 'INVITED' ? (
            <li className="adm-action">
              <div>
                <p className="adm-action__name">Send the welcome email again</p>
                <p className="adm-row__meta">Same temporary password, and the 3 days start again.</p>
              </div>
              <Button size="sm" icon={<Mail aria-hidden="true" />} onClick={sendAgain} loading={resend.isPending} aria-label={`Send again to ${name}`}>
                Send again
              </Button>
            </li>
          ) : null}
          <li className="adm-action">
            <div>
              <p className="adm-action__name">{state === 'OFF' ? 'Turn access back on' : 'Turn access off'}</p>
              <p className="adm-row__meta">
                {state === 'OFF'
                  ? 'They can sign in again.'
                  : 'They are signed out within a minute and cannot sign in. Their data is kept.'}
              </p>
            </div>
            {state === 'OFF' ? (
              <Button size="sm" icon={<Power aria-hidden="true" />} onClick={turnOn} loading={access.isPending} aria-label={`Turn on ${name}`}>
                Turn on
              </Button>
            ) : (
              <Button size="sm" icon={<Power aria-hidden="true" />} onClick={() => setAsking('off')} aria-label={`Turn off ${name}`}>
                Turn off
              </Button>
            )}
          </li>
          <li className="adm-action">
            <div>
              <p className="adm-action__name">Delete this person</p>
              <p className="adm-row__meta">Removes their sign-in and personal data for good. Their bets are kept.</p>
            </div>
            <Button size="sm" variant="danger" icon={<Trash2 aria-hidden="true" />} onClick={() => setAsking('delete')} aria-label={`Delete ${name}`}>
              Delete
            </Button>
          </li>
        </ul>
      </LiquidGlass>
      <ConfirmDialog
        open={asking === 'off'}
        title={`Turn off ${name}?`}
        description="They are signed out within a minute and cannot sign in. Their data is kept, and you can turn them on again."
        confirmLabel="Yes, turn off"
        tone="danger"
        busy={access.isPending}
        onConfirm={turnOff}
        onCancel={() => setAsking(null)}
      />
      <ConfirmDialog
        open={asking === 'delete'}
        title={`Delete ${name}?`}
        description={
          <>
            {person.signIn.email ? <>{person.signIn.email}: </> : null}their sign-in is deleted, and their name, email, settings and
            notifications are cleared. This cannot be undone. <strong>What is kept:</strong> their bets and the audit trail stay, under the name
            &ldquo;Removed user&rdquo;, because money records are never erased.
          </>
        }
        confirmLabel="Yes, delete"
        tone="danger"
        busy={remove.isPending}
        onConfirm={doDelete}
        onCancel={() => setAsking(null)}
      />
    </>
  );
}

function Person({ id }: { id: string }) {
  const people = usePeople();
  const settings = usePersonSettings(id);
  const picks = usePersonPicks(id);
  const bets = usePersonBets(id);
  const accounts = usePersonAccounts(id);
  const stop = useStopPersonBetting(id);
  const { toast } = useToast();
  const navigate = useNavigate();
  const [confirmStop, setConfirmStop] = useState(false);

  const person = people.data?.find((p) => p.data?.id === id);
  if (people.isLoading) return <LoadingCards count={2} label="Loading" />;
  if (people.isError) return <QueryError error={people.error} onRetry={() => people.refetch()} retrying={people.isFetching} />;
  if (!person?.data) {
    return <EmptyState title="We could not find this person" description="They may have been removed." />;
  }
  const email = personName(person);
  const state = personState(person);
  const stopped = settings.data?.money.globalStop === true;
  const stopKnown = settings.isSuccess;

  const doStop = () =>
    stop.mutate(undefined, {
      onSuccess: () => {
        setConfirmStop(false);
        toast({ title: `STOP BETTING is on for ${email}`, tone: 'positive', statusLabel: 'Done' });
      },
      onError: (e) => {
        setConfirmStop(false);
        toast({ title: 'Could not switch it on', description: errorMessage(e), tone: 'negative' });
      },
    });

  return (
    <>
      <Link to="/admin" className="adm-back">
        <ChevronLeft aria-hidden="true" /> All people
      </Link>
      <LiquidGlass variant="card" className="f-panel adm-summary">
        <div className="adm-summary__head">
          <Avatar name={email} size="lg" />
          <div className="adm-summary__id">
            <NameEditor person={person} />
            <p className="adm-row__meta adm-summary__email">{person.signIn.email}</p>
            <StatusChip tone={STATE[state].tone} label={STATE[state].label} size="sm" />
          </div>
        </div>
        <dl className="adm-facts">
          <Fact label="Last here">{person.data.lastSeenAtUtc ? timeAgo(person.data.lastSeenAtUtc) : 'Never'}</Fact>
          <Fact label="Waiting picks">{person.data.picksWaiting}</Fact>
          <Fact label="Bets">{person.data.bets}</Fact>
          <Fact label="Accounts">{person.data.accounts}</Fact>
        </dl>
        <div className="adm-summary__stop">
          {settings.isError ? (
            <QueryError error={settings.error} onRetry={() => settings.refetch()} retrying={settings.isFetching} title="Settings did not load" />
          ) : !stopKnown ? (
            <LoadingCards count={1} height="2rem" label="Loading" />
          ) : stopped ? (
            <StatusChip tone="warning" label="STOP BETTING is on" />
          ) : (
            <Button variant="danger" icon={<OctagonX aria-hidden="true" />} onClick={() => setConfirmStop(true)} loading={stop.isPending}>
              Switch STOP BETTING on
            </Button>
          )}
          {stopKnown ? (
            <p className="adm-row__meta">
              {stopped
                ? 'Only they can switch it off again.'
                : 'Stops all new bets for this person at once. Only they can switch it off again.'}
            </p>
          ) : null}
        </div>
        <p className="adm-note">
          <Info aria-hidden="true" /> You can read their records and switch STOP BETTING on. You can never accept a bet for them or change their
          money limits. Bets and the audit trail are never edited or erased.
        </p>
      </LiquidGlass>

      <Actions
        person={person}
        onDeleted={(who) => {
          toast({ title: `${who} was deleted`, tone: 'positive', statusLabel: 'Done' });
          navigate('/admin');
        }}
      />

      <Section title="Picks" description="Bets the AI suggested to them." id="person-picks">
        <Rows q={{ ...picks, data: picks.data?.recommendations }} empty="No picks">
          {(items) => (
            <ul className="adm-list">
              {items.slice(0, SHOWN).map((r) => {
                const word = PICK_WORDS[r.status] ?? { label: r.status, tone: 'neutral' as const };
                return (
                  <li key={r.id} className="adm-row">
                    <div className="adm-row__who">
                      <p className="adm-row__email">
                        {r.fixture.homeTeam} vs {r.fixture.awayTeam}
                      </p>
                      <p className="adm-row__meta">
                        {r.market.label}. Odds {formatOdds(r.quote.odds)}. {timeAgo(r.createdAtUtc)}.
                      </p>
                    </div>
                    <StatusChip tone={word.tone} label={word.label} size="sm" />
                  </li>
                );
              })}
            </ul>
          )}
        </Rows>
        <CutNote total={picks.data?.recommendations.length ?? 0} />
      </Section>

      <Section title="Bets" description="Records of every bet. They can be read but never changed or erased." id="person-bets">
        <Rows q={{ ...bets, data: bets.data?.bets }} empty="No bets">
          {(items) => (
            <ul className="adm-list">
              {items.slice(0, SHOWN).map((b) => {
                const word = BET_WORDS[b.state] ?? { label: b.state, tone: 'neutral' as const };
                return (
                  <li key={b.id} className="adm-row">
                    <div className="adm-row__who">
                      <p className="adm-row__email">
                        {formatMoney(b.stake)} at {formatOdds(b.acceptedOdds ?? b.requestedOdds)}
                      </p>
                      <p className="adm-row__meta">Paper bet (practice, no real money). {timeAgo(b.createdAtUtc)}.</p>
                    </div>
                    <StatusChip tone={word.tone} label={word.label} size="sm" />
                  </li>
                );
              })}
            </ul>
          )}
        </Rows>
        <CutNote total={bets.data?.bets.length ?? 0} />
      </Section>

      <Section title="Accounts" description="Bookmaker accounts. Balances are the last known figures." id="person-accounts">
        <Rows q={{ ...accounts, data: accounts.data?.accounts }} empty="No accounts">
          {(items) => (
            <ul className="adm-list">
              {items.map((a) => (
                <li key={a.id} className="adm-row">
                  <div className="adm-row__who">
                    <p className="adm-row__email">{a.displayName}</p>
                    <p className="adm-row__meta">
                      {a.provider}. {a.balance ? `Balance ${formatMoney(a.balance)}.` : 'No balance known.'}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Rows>
      </Section>

      <Section title="Notifications" description="You can delete a notification." id="person-notifications">
        <Notifications id={id} email={email} />
      </Section>

      <ConfirmDialog
        open={confirmStop}
        title={`Switch STOP BETTING on for ${email}?`}
        description="No new bets can be placed for them until they switch it off themselves."
        confirmLabel="Yes, stop their betting"
        tone="danger"
        busy={stop.isPending}
        onConfirm={doStop}
        onCancel={() => setConfirmStop(false)}
      />
    </>
  );
}

export default function AdminPersonPage() {
  const { id = '' } = useParams();
  return (
    <AdminGate>
      <PageStack>
        <Person id={id} />
      </PageStack>
    </AdminGate>
  );
}
