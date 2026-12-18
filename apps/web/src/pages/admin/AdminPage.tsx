import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bot, ChevronRight, Info, UserPlus, Users } from 'lucide-react';
import { errorMessage } from '../../api/client';
import { personName, personState, usePeople, useRemovePerson, type Person, type PersonState } from '../../api/admin';
import { LiquidGlass } from '../../components/glass/LiquidGlass';
import { Button } from '../../components/ui/Button';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { SearchInput, SegmentedControl } from '../../components/ui/Inputs';
import { EmptyState } from '../../components/ui/States';
import { StatusChip } from '../../components/ui/StatusChip';
import { useToast } from '../../components/ui/Toast';
import { LinkButton, LoadingCards, PageStack, QueryError, Section } from '../../components/features/common/Page';
import { timeAgo } from '../../lib/format';
import { AddPersonSheet } from './AddPersonSheet';
import { AdminGate } from './AdminGate';
import { Avatar, STATE, plural } from './peopleUi';
import './admin.css';

type Filter = 'ALL' | 'ACTIVE' | 'INVITED' | 'OFF';

const FILTERS: { value: Filter; label: string }[] = [
  { value: 'ALL', label: 'Everyone' },
  { value: 'ACTIVE', label: 'Active' },
  { value: 'INVITED', label: 'Invited' },
  { value: 'OFF', label: 'Turned off' },
];

const matchesFilter = (state: PersonState, f: Filter) => f === 'ALL' || state === f || (f === 'ACTIVE' && state === 'ADMIN');

function matchesSearch(p: Person, q: string): boolean {
  if (!q) return true;
  const hay = `${personName(p)} ${p.signIn.email ?? ''}`.toLowerCase();
  return q
    .toLowerCase()
    .split(/\s+/)
    .every((w) => hay.includes(w));
}

function Row({ person, onFinish }: { person: Person; onFinish: (p: Person) => void }) {
  const state = personState(person);
  const info = STATE[state];
  const name = personName(person);
  const email = person.signIn.email;
  const meta =
    state === 'INVITED'
      ? `Invited ${person.signIn.createdAtUtc ? timeAgo(person.signIn.createdAtUtc) : 'recently'}`
      : person.data?.lastSeenAtUtc
        ? `Last here ${timeAgo(person.data.lastSeenAtUtc)}`
        : state === 'REMOVING'
          ? info.explain
          : 'Has not been here yet';
  const body = (
    <>
      <Avatar name={name} />
      <span className="adm-person__who">
        <span className="adm-person__name">{name}</span>
        {email && email !== name ? <span className="adm-person__email">{email}</span> : null}
        <span className="adm-person__meta">
          {meta}
          {person.data && state !== 'REMOVING' && state !== 'INVITED'
            ? `. ${plural(person.data.picksWaiting, 'pick', 'picks')} waiting, ${plural(person.data.bets, 'bet', 'bets')}`
            : ''}
        </span>
      </span>
      <StatusChip tone={info.tone} label={info.label} size="sm" />
    </>
  );
  if (person.data && state !== 'REMOVING') {
    return (
      <li>
        <Link className="adm-person" to={`/admin/${person.data.id}`}>
          {body}
          <ChevronRight className="adm-person__go" aria-hidden="true" />
        </Link>
      </li>
    );
  }
  return (
    <li className="adm-person adm-person--static">
      {body}
      {state === 'REMOVING' ? (
        <Button size="sm" variant="danger" onClick={() => onFinish(person)} aria-label={`Finish removing ${name}`}>
          Finish removing
        </Button>
      ) : null}
    </li>
  );
}

function ListSkeleton() {
  return <LoadingCards count={3} height="4.5rem" label="Loading people" />;
}

function People({ onAdd }: { onAdd: () => void }) {
  const people = usePeople();
  const remove = useRemovePerson();
  const { toast } = useToast();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('ALL');
  const [finishing, setFinishing] = useState<Person | null>(null);

  const list = useMemo(() => people.data ?? [], [people.data]);
  const shown = useMemo(
    () => list.filter((p) => matchesFilter(personState(p), filter) && matchesSearch(p, query.trim())),
    [list, filter, query],
  );

  if (people.isLoading) return <ListSkeleton />;
  if (people.isError) return <QueryError error={people.error} onRetry={() => people.refetch()} retrying={people.isFetching} />;

  const finish = () => {
    if (!finishing) return;
    const name = personName(finishing);
    remove.mutate(finishing, {
      onSuccess: () => toast({ title: `${name} was removed`, tone: 'positive', statusLabel: 'Done' }),
      onError: (e) => toast({ title: 'That did not finish', description: errorMessage(e), tone: 'negative' }),
      onSettled: () => setFinishing(null),
    });
  };

  const others = list.filter((p) => personState(p) !== 'ADMIN');
  if (others.length === 0 && !people.isFetching) {
    return (
      <>
        <LiquidGlass variant="card" className="f-panel adm-panel">
          <ul className="adm-people" aria-label="People">
            {list.map((p) => (
              <Row key={p.signIn.sub} person={p} onFinish={setFinishing} />
            ))}
          </ul>
        </LiquidGlass>
        <EmptyState
          icon={<Users />}
          title="It is only you so far"
          description="Add the first person. They get an email with one button that opens Edgeline."
          action={
            <Button variant="primary" icon={<UserPlus aria-hidden="true" />} onClick={onAdd}>
              Add a person
            </Button>
          }
        />
      </>
    );
  }

  return (
    <>
      <div className="adm-tools">
        <SearchInput label="Search people" placeholder="Search by name or email" value={query} onChange={setQuery} className="adm-tools__search" />
        <SegmentedControl label="Show" hideLabel options={FILTERS} value={filter} onChange={setFilter} className="adm-tools__filter" />
      </div>
      {shown.length === 0 ? (
        <EmptyState
          icon={<Users />}
          title="No one matches"
          description={query ? `Nobody called "${query.trim()}" in this view.` : 'Nobody is in this view.'}
          action={
            <Button
              variant="secondary"
              onClick={() => {
                setQuery('');
                setFilter('ALL');
              }}
            >
              Show everyone
            </Button>
          }
        />
      ) : (
        <LiquidGlass variant="card" className="f-panel adm-panel">
          <ul className="adm-people" aria-label="People">
            {shown.map((p) => (
              <Row key={p.signIn.sub} person={p} onFinish={setFinishing} />
            ))}
          </ul>
        </LiquidGlass>
      )}
      <p className="adm-count" aria-live="polite">
        {shown.length === list.length ? plural(list.length, 'person', 'people') : `${shown.length} of ${list.length}`}
      </p>
      <ConfirmDialog
        open={finishing !== null}
        title={`Finish removing ${finishing ? personName(finishing) : 'this person'}?`}
        description="Their sign-in is deleted now. Their personal data was already cleared. This cannot be undone."
        confirmLabel="Yes, finish removing"
        tone="danger"
        busy={remove.isPending}
        onConfirm={finish}
        onCancel={() => setFinishing(null)}
      />
    </>
  );
}

export default function AdminPage() {
  const [adding, setAdding] = useState(false);
  return (
    <AdminGate>
      <PageStack>
        <Section
          title="Everyone who can sign in"
          description="Only you can add people, and nobody can sign themselves up."
          id="people"
          className="adm-section"
          action={
            <Button variant="primary" icon={<UserPlus aria-hidden="true" />} onClick={() => setAdding(true)}>
              Add person
            </Button>
          }
        >
          <div className="adm-people-wrap" data-whatsnew="people">
            <People onAdd={() => setAdding(true)} />
          </div>
        </Section>
        <Section
          title="AI keys and limits"
          description="The AI provider keys for the AI analyst, and how many questions people may ask."
          id="ai"
          className="adm-section"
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
        <AddPersonSheet open={adding} onClose={() => setAdding(false)} />
      </PageStack>
    </AdminGate>
  );
}
