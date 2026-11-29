import { ArrowRight, CircleCheck, CircleHelp, Clock, Lightbulb, Radar, Shirt } from 'lucide-react';
import type { MonitoredFixture } from '../../api/schemas';
import { useFixtures } from '../../api/hooks';
import { LiquidGlass } from '../../components/glass/LiquidGlass';
import { EmptyState } from '../../components/ui/States';
import { StatusChip } from '../../components/ui/StatusChip';
import { LoadingCards, PageStack, QueryError, Section } from '../../components/features/common/Page';
import { DemoChip } from '../../components/features/common/ModeChips';
import { useNow, useTimeZone } from '../../components/features/common/hooks';
import {
  CERTAINTY_INFO,
  FIXTURE_STATUS_INFO,
  LINEUP_STATUS_INFO,
  POSITION_NAME,
  isBigRoleChange,
  roleChangeText,
} from '../../components/features/common/labels';
import { formatKickoff, timeAgo } from '../../lib/format';
import './live.css';

const CERTAINTY_ICON = {
  CONFIRMED: <CircleCheck aria-hidden="true" />,
  INFERRED: <Lightbulb aria-hidden="true" />,
  UNCERTAIN: <CircleHelp aria-hidden="true" />,
} as const;

function FixtureCard({ m }: { m: MonitoredFixture }) {
  const now = useNow();
  const timeZone = useTimeZone();
  const f = m.fixture;
  const kickoff = formatKickoff(f.kickoffUtc, timeZone, now);
  const status = FIXTURE_STATUS_INFO[f.status] ?? FIXTURE_STATUS_INFO.SCHEDULED!;
  const lineup = LINEUP_STATUS_INFO[m.lineupStatus] ?? LINEUP_STATUS_INFO.UNKNOWN!;
  const changes = [...m.roleChanges].sort(
    (a, b) =>
      Number(isBigRoleChange(b.player.usualPosition, b.matchRole.position)) -
      Number(isBigRoleChange(a.player.usualPosition, a.matchRole.position)),
  );

  return (
    <LiquidGlass as="article" variant="card" className="live-card" aria-label={`${f.homeTeam} vs ${f.awayTeam}`}>
      <header className="live-card__top">
        <div className="live-card__titles">
          <span className="live-card__competition">{f.competition}</span>
          <h3 className="live-card__match">
            {f.homeTeam} <span className="muted">vs</span> {f.awayTeam}
          </h3>
          <span className="live-card__kickoff">
            <Clock aria-hidden="true" />
            {kickoff.absolute} <span className="muted">({kickoff.relative})</span>
          </span>
        </div>
        <div className="f-chips">
          <StatusChip tone={status.tone} label={status.label} size="sm" title={status.explain} />
          {m.dataSource === 'DEMO' ? <DemoChip /> : null}
        </div>
      </header>

      <div className="live-card__lineup">
        <StatusChip tone={lineup.tone} label={lineup.label} size="sm" title={lineup.explain} icon={<Shirt aria-hidden="true" />} />
        <span className="live-card__updated">
          {m.lineupUpdatedAtUtc ? `Updated ${timeAgo(m.lineupUpdatedAtUtc, now)}` : lineup.explain}
        </span>
      </div>

      <dl className="live-card__formations">
        <div>
          <dt>{f.homeTeam}</dt>
          <dd>{m.formationHome ?? 'Formation not known yet'}</dd>
        </div>
        <div>
          <dt>{f.awayTeam}</dt>
          <dd>{m.formationAway ?? 'Formation not known yet'}</dd>
        </div>
      </dl>

      <div className="live-card__changes">
        <h4 className="live-card__subtitle">Players in a new role</h4>
        {changes.length === 0 ? (
          <p className="muted">No role changes spotted yet. This is where we look for picks.</p>
        ) : (
          <ul className="live-roles">
            {changes.map(({ player, matchRole }) => {
              const big = isBigRoleChange(player.usualPosition, matchRole.position);
              const text = roleChangeText(player.usualPosition, matchRole.position) ?? 'Same role as usual';
              const certainty = CERTAINTY_INFO[matchRole.certainty];
              return (
                <li key={player.id} className={['live-role', big ? 'is-big' : ''].join(' ')}>
                  <div className="live-role__main">
                    <p className="live-role__name">
                      {player.name} <span className="muted">({player.team})</span>
                    </p>
                    <p className="live-role__change">
                      {big ? <strong>{text}</strong> : text}
                    </p>
                    <p className="live-role__pos">
                      {POSITION_NAME[player.usualPosition]}
                      <ArrowRight aria-hidden="true" />
                      {POSITION_NAME[matchRole.position]}
                      <span className="muted"> · {matchRole.source}</span>
                    </p>
                  </div>
                  <StatusChip
                    tone={certainty.tone}
                    label={certainty.label}
                    icon={CERTAINTY_ICON[matchRole.certainty]}
                    size="sm"
                    title={certainty.explain}
                  />
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </LiquidGlass>
  );
}

export default function LivePage() {
  const fixtures = useFixtures();

  if (fixtures.isPending) return <LoadingCards count={2} height="8rem" label="Loading matches" />;
  if (fixtures.isError)
    return (
      <QueryError
        error={fixtures.error}
        onRetry={() => void fixtures.refetch()}
        retrying={fixtures.isFetching}
        title="Matches didn't load"
      />
    );

  const list = [...fixtures.data.fixtures].sort((a, b) => a.fixture.kickoffUtc.localeCompare(b.fixture.kickoffUtc));
  if (list.length === 0) {
    return (
      <EmptyState
        icon={<Radar />}
        title="No matches being watched"
        description="When a match is coming up in a competition you follow, it shows up here with its lineups and any players in a new role."
      />
    );
  }

  const live = list.filter((m) => m.fixture.status === 'LIVE');
  const upcoming = list.filter((m) => m.fixture.status === 'SCHEDULED');
  const other = list.filter((m) => m.fixture.status !== 'LIVE' && m.fixture.status !== 'SCHEDULED');

  const group = (title: string, desc: string, items: MonitoredFixture[]) =>
    items.length > 0 ? (
      <Section title={title} description={desc}>
        <div className="live-grid">
          {items.map((m) => (
            <FixtureCard key={m.fixture.id} m={m} />
          ))}
        </div>
      </Section>
    ) : null;

  return (
    <PageStack>
      <p className="muted live-intro">
        These are the matches we watch. We look for players who play in an unusual role, for example a defender playing as a striker.
      </p>
      {group('Playing now', 'Matches that have kicked off.', live)}
      {group('Coming up', 'Matches that have not started yet, soonest first.', upcoming)}
      {group('Finished or moved', 'Matches that are over, postponed or cancelled.', other)}
    </PageStack>
  );
}
