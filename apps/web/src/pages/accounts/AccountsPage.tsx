import { Landmark, Link2, Lock, Unlink } from 'lucide-react';
import type { BookmakerAccount } from '../../api/types';
import { useAccounts } from '../../api/hooks';
import { LiquidGlass } from '../../components/glass/LiquidGlass';
import { Button } from '../../components/ui/Button';
import { EmptyState } from '../../components/ui/States';
import { InfoTip } from '../../components/ui/InfoTip';
import { StatusChip } from '../../components/ui/StatusChip';
import { CapabilityList } from '../../components/features/common/CapabilityList';
import { DemoChip } from '../../components/features/common/ModeChips';
import { Fact, LoadingCards, Notice, PageStack, QueryError, Section } from '../../components/features/common/Page';
import { useNow, useTimeZone } from '../../components/features/common/hooks';
import { CONNECTION_INFO } from '../../components/features/common/labels';
import { formatClock } from '../../components/features/recommendation/recFormat';
import { formatMoney, timeAgo } from '../../lib/format';
import './accounts.css';

const LATER = 'Connecting real accounts comes in a later stage.';

function AccountCard({ a }: { a: BookmakerAccount }) {
  const now = useNow();
  const timeZone = useTimeZone();
  // A demo account is made up: there is nothing to log in to, so never ask for details.
  const demoLike = a.dataSource === 'DEMO' && (a.connection === 'PENDING_CREDENTIALS' || a.connection === 'DEMO');
  const conn = demoLike
    ? CONNECTION_INFO.DEMO!
    : (CONNECTION_INFO[a.connection] ?? { label: a.connection, tone: 'neutral' as const, explain: '' });
  const hintId = `acct-${a.id}-later`;
  return (
    <LiquidGlass as="article" variant="card" className="acct-card" aria-label={a.displayName}>
      <header className="acct-card__top">
        <div className="acct-card__titles">
          <h3 className="acct-card__name">{a.displayName}</h3>
          <span className="acct-card__provider">{a.provider}</span>
        </div>
        <div className="f-chips">
          <StatusChip tone={conn.tone} label={conn.label} size="sm" title={conn.explain} />
          {a.dataSource === 'DEMO' ? <DemoChip /> : null}
        </div>
      </header>
      <p className="acct-card__explain">{conn.explain}</p>

      <dl className="f-facts">
        <Fact label="Balance">{a.balance ? formatMoney(a.balance) : 'Not available'}</Fact>
        <Fact label="Free to bet">{a.availableBalance ? formatMoney(a.availableBalance) : 'Not available'}</Fact>
        <Fact label="In open bets" extra={<InfoTip term="exposure" />}>
          {a.openExposure ? formatMoney(a.openExposure) : 'Not available'}
        </Fact>
        <Fact label="Currency">{a.currency}</Fact>
      </dl>
      <p className="acct-card__time">
        {a.balanceAtUtc
          ? `Balance checked ${formatClock(a.balanceAtUtc, timeZone)} (${timeAgo(a.balanceAtUtc, now)})`
          : 'Balance has never been checked.'}
      </p>

      <div className="acct-card__caps">
        <h4 className="acct-card__subtitle">What this connection can do</h4>
        <CapabilityList items={a.capabilities} demo={a.dataSource === 'DEMO'} />
      </div>

      <div className="acct-card__actions">
        <Button variant="secondary" icon={<Link2 aria-hidden="true" />} disabled aria-describedby={hintId}>
          Connect
        </Button>
        <Button variant="ghost" icon={<Unlink aria-hidden="true" />} disabled aria-describedby={hintId}>
          Remove access
        </Button>
        <p id={hintId} className="acct-card__later">
          <Lock aria-hidden="true" />
          {LATER}
        </p>
      </div>
    </LiquidGlass>
  );
}

export default function AccountsPage() {
  const accounts = useAccounts();

  return (
    <PageStack>
      <Notice icon={<Lock />} title="Only practice accounts for now">
        bet-ai can never move money on its own. {LATER} Until then every bet is a paper bet (practice, no real money).
      </Notice>
      {accounts.isPending ? (
        <LoadingCards count={2} height="10rem" label="Loading accounts" />
      ) : accounts.isError ? (
        <QueryError
          error={accounts.error}
          onRetry={() => void accounts.refetch()}
          retrying={accounts.isFetching}
          title="Accounts didn't load"
        />
      ) : accounts.data.length === 0 ? (
        <EmptyState
          icon={<Landmark />}
          title="No bookmaker accounts yet"
          description={`Bookmaker accounts you link will show up here with their balance and what they can do. ${LATER}`}
        />
      ) : (
        <Section title="Bookmaker accounts" description="Each card shows the money in the account and what the app is allowed to do with it.">
          <div className="acct-grid">
            {accounts.data.map((a) => (
              <AccountCard key={a.id} a={a} />
            ))}
          </div>
        </Section>
      )}
    </PageStack>
  );
}
