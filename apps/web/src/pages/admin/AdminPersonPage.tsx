import { useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ChevronLeft, OctagonX, Trash2 } from 'lucide-react';
import { errorMessage } from '../../api/client';
import {
  useDeletePersonNotification,
  usePeople,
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
import { AdminGate } from './AdminGate';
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

function Person({ id }: { id: string }) {
  const people = usePeople();
  const settings = usePersonSettings(id);
  const picks = usePersonPicks(id);
  const bets = usePersonBets(id);
  const accounts = usePersonAccounts(id);
  const stop = useStopPersonBetting(id);
  const { toast } = useToast();
  const [confirmStop, setConfirmStop] = useState(false);

  const person = people.data?.find((p) => p.data?.id === id);
  if (people.isLoading) return <LoadingCards count={2} label="Loading" />;
  if (people.isError) return <QueryError error={people.error} onRetry={() => people.refetch()} retrying={people.isFetching} />;
  if (!person?.data) {
    return <EmptyState title="We could not find this person" description="They may have been removed." />;
  }
  const email = person.signIn.email ?? person.data.displayName;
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
        <h2 className="adm-summary__name">{email}</h2>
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
