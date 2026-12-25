import { Landmark, Lock } from 'lucide-react';
import type { BookmakerAccount, Money } from '../../api/types';
import { useAccounts } from '../../api/hooks';
import { LiquidGlass } from '../../components/glass/LiquidGlass';
import { Disclosure } from '../../components/ui/Disclosure';
import { EmptyState } from '../../components/ui/States';
import { InfoTip } from '../../components/ui/InfoTip';
import { StatTile } from '../../components/ui/StatTile';
import { StatusChip } from '../../components/ui/StatusChip';
import { CapabilityList } from '../../components/features/common/CapabilityList';
import { DemoChip } from '../../components/features/common/ModeChips';
import { LoadingCards, Notice, PageStack, QueryError, Section } from '../../components/features/common/Page';
import { StaleNotice } from '../../components/features/common/QueryState';
import { useNow, useTimeZone } from '../../components/features/common/hooks';
import { CONNECTION_INFO } from '../../components/features/common/labels';
import { formatClock } from '../../components/features/recommendation/recFormat';
import { formatMoney, parseDecimal, timeAgo } from '../../lib/format';
import './accounts.css';
import { APP_NAME } from '../../brand';

const PRACTICE = 'Every bet is a paper bet (practice, no real money).';

/** Two decimal strings for the same amount ("50.00" and "50"). Compared as Decimal, never as numbers. */
function sameAmount(a: string, b: string): boolean {
  const x = parseDecimal(a);
  const y = parseDecimal(b);
  return x !== null && y !== null && x.equals(y);
}

/** A demo account is made up: there is nothing to log in to, so never ask for details. */
function isDemoLike(a: BookmakerAccount): boolean {
  return a.dataSource === 'DEMO' && (a.connection === 'PENDING_CREDENTIALS' || a.connection === 'DEMO');
}

function connectionOf(a: BookmakerAccount) {
  const demoLike = isDemoLike(a);
  return demoLike ? CONNECTION_INFO.DEMO! : (CONNECTION_INFO[a.connection] ?? { label: a.connection, tone: 'neutral' as const, explain: '' });
}

/**
 * Status said once: a made-up account shows only the DEMO chip (its sentence says "Nothing to
 * connect"); any other account shows its connection status as icon + word.
 */
function AccountChips({ a }: { a: BookmakerAccount }) {
  const conn = connectionOf(a);
  return (
    <div className="f-chips acct-chips">
      {isDemoLike(a) ? null : <StatusChip tone={conn.tone} label={conn.label} size="sm" title={conn.explain} />}
      {a.dataSource === 'DEMO' ? <DemoChip /> : null}
    </div>
  );
}

/** The line under an account's name. A provider with the same name is not said twice. */
function Provider({ a }: { a: BookmakerAccount }) {
  return (
    <>
      {a.provider === a.displayName ? null : `${a.provider} · `}
      <span className="figure">{a.currency}</span>
    </>
  );
}

function Capabilities({ a }: { a: BookmakerAccount }) {
  const ready = a.capabilities.filter((c) => c.status === 'SUPPORTED').length;
  return (
    <Disclosure className="acct-caps" summary="What it can do" meta={`${ready} of ${a.capabilities.length} ready`}>
      <CapabilityList items={a.capabilities} demo={a.dataSource === 'DEMO'} />
    </Disclosure>
  );
}

/** A money figure as the exact server string, rolling only its changed characters on a refetch. */
function money(m: Money | null): { value: string; decimal?: string } {
  return m ? { value: formatMoney(m), decimal: m.amount } : { value: 'Not available' };
}

/**
 * An account that holds practice money (the paper wallet): its figures as stat tiles on one baseline
 * (TickFigure: changed digits roll, always landing on the server string), then what it can do.
 * "Free to bet" shows only when it differs from the balance (money is tied up in open bets).
 */
function MoneyAccount({ a }: { a: BookmakerAccount }) {
  const now = useNow();
  const timeZone = useTimeZone();
  const balance = money(a.balance);
  const free = money(a.availableBalance);
  const open = money(a.openExposure);
  const freeDiffers = free.decimal === undefined || balance.decimal === undefined || !sameAmount(free.decimal, balance.decimal);
  return (
    <article className="acct-money" aria-label={a.displayName}>
      <header className="acct-money__head">
        <div className="acct-card__titles">
          <h3 className="acct-card__name">{a.displayName}</h3>
          <span className="acct-card__provider">
            <Provider a={a} />
          </span>
        </div>
        <AccountChips a={a} />
      </header>
      <div className="acct-tiles">
        <StatTile
          label="Balance"
          value={balance.value}
          decimal={balance.decimal}
          hint={
            a.balanceAtUtc ? `Checked ${formatClock(a.balanceAtUtc, timeZone)} (${timeAgo(a.balanceAtUtc, now)})` : 'Never checked'
          }
        />
        {freeDiffers ? <StatTile label="Free to bet" value={free.value} decimal={free.decimal} hint="Not tied up in open bets" /> : null}
        <StatTile
          label="In open bets"
          value={open.value}
          decimal={open.decimal}
          extra={<InfoTip term="exposure" />}
          hint="On bets that are not finished yet"
        />
      </div>
      <Capabilities a={a} />
    </article>
  );
}

/** A bookmaker account without money in it: one quiet row (fictional names only in DEMO data). */
function AccountRow({ a }: { a: BookmakerAccount }) {
  const conn = connectionOf(a);
  return (
    <li className="acct-row">
      <article className="acct-row__body" aria-label={a.displayName}>
        <header className="acct-row__head">
          <div className="acct-card__titles">
            <h3 className="acct-row__name">{a.displayName}</h3>
            <span className="acct-card__provider">
              <Provider a={a} />
            </span>
          </div>
          <AccountChips a={a} />
        </header>
        {isDemoLike(a) ? null : <p className="acct-card__explain">{conn.explain}</p>}
        <Capabilities a={a} />
      </article>
    </li>
  );
}

export default function AccountsPage() {
  const accounts = useAccounts();

  if (accounts.isPending) {
    return (
      <PageStack>
        <LoadingCards count={2} height="10rem" label="Loading accounts" />
      </PageStack>
    );
  }
  if (accounts.data === undefined) {
    return (
      <PageStack>
        <QueryError error={accounts.error} onRetry={() => void accounts.refetch()} retrying={accounts.isFetching} title="Accounts didn't load" />
      </PageStack>
    );
  }

  // Paper mode: only made-up (DEMO) accounts are shown. A locked real bookmaker adapter is never
  // listed here, so nothing on this page points at real-money betting.
  const shown = accounts.data.filter((a) => a.dataSource === 'DEMO');
  const withMoney = shown.filter((a) => a.balance !== null);
  const others = shown.filter((a) => a.balance === null);

  return (
    <PageStack>
      <StaleNotice queries={[accounts]} />
      <Notice icon={<Lock />} title="Only practice accounts for now">
        {APP_NAME} can never move money on its own. {PRACTICE}
      </Notice>
      {shown.length === 0 ? (
        <EmptyState
          icon={<Landmark />}
          title="No accounts yet"
          description={`Accounts show up here with their balance and what the app may do with them. ${PRACTICE}`}
        />
      ) : null}
      {withMoney.length > 0 ? (
        <Section title="Practice money" description="Tracked like a real account, but no real money moves.">
          <div className="acct-money-list">
            {withMoney.map((a) => (
              <MoneyAccount key={a.id} a={a} />
            ))}
          </div>
        </Section>
      ) : null}
      {others.length > 0 ? (
        <Section
          title="Bookmaker accounts"
          description={
            others.every(isDemoLike)
              ? 'Made-up demo accounts: nothing to connect and no money held.'
              : 'No money is held in these. Each row says what the app may do with it.'
          }
        >
          <LiquidGlass variant="card" className="acct-rows-panel">
            <ul className="acct-grid acct-rows">
              {others.map((a) => (
                <AccountRow key={a.id} a={a} />
              ))}
            </ul>
          </LiquidGlass>
        </Section>
      ) : null}
    </PageStack>
  );
}
