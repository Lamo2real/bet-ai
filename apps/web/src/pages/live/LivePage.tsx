import type { CSSProperties } from 'react';
import { ArrowRight, CircleCheck, CircleHelp, Clock, ClockAlert, Lightbulb, Radar } from 'lucide-react';
import type { MonitoredFixture } from '../../api/types';
import { useFixtures } from '../../api/hooks';
import { LiquidGlass } from '../../components/glass/LiquidGlass';
import { EmptyState } from '../../components/ui/States';
import { StatusChip } from '../../components/ui/StatusChip';
import { LoadingCards, PageStack, QueryError, Section } from '../../components/features/common/Page';
import { StaleNotice } from '../../components/features/common/QueryState';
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
import { STAGGER_CAP, STAGGER_STEP } from '../../lib/motion/tokens';
import { lineupFreshness } from './freshness';
import { useNewKeys } from '../../lib/motion/sessionSeen';
import './live.css';

/** Role certainty on Live: confirmed is positive, our guess is a neutral wait, not sure is a warning. */
const CERTAINTY_TONE = { CONFIRMED: 'positive', INFERRED: 'expected', UNCERTAIN: 'warning' } as const;

const CERTAINTY_ICON = {
  CONFIRMED: <CircleCheck aria-hidden="true" />,
  INFERRED: <Lightbulb aria-hidden="true" />,
  UNCERTAIN: <CircleHelp aria-hidden="true" />,
} as const;

/** Lineup chip: Confirmed (check), Expected (clock, neutral), not known yet (warning). Icon and word, never colour alone. */
const LINEUP_TONE = { CONFIRMED: 'positive', EXPECTED: 'expected', UNKNOWN: 'warning' } as const;

/** The fixture status is said by the section title for live and upcoming matches, so it shows only where it adds news. */
const SAID_BY_SECTION = new Set(['LIVE', 'SCHEDULED']);

/**
 * Lineup freshness: a hairline that fills toward the moment the lineup news goes stale, stepping once
 * a minute. aria-hidden: the words next to it say the same. At expiry it says "Expired" with an icon.
 */
function LineupFreshness({
  updatedIso,
  kickoffIso,
  status,
  now,
  lineupExplain,
}: {
  updatedIso: string | null;
  kickoffIso: string;
  status: string;
  now: Date;
  lineupExplain: string;
}) {
  if (!updatedIso) return <span className="live-card__updated">{lineupExplain}</span>;
  const f = lineupFreshness(updatedIso, kickoffIso, now.getTime(), status);
  const ago = timeAgo(updatedIso, now);
  // Once a match has kicked off (or is over or moved) the lineup cannot go stale: just say when it came in.
  if (!f.tracked) return <span className="live-card__updated">Lineup updated {ago}</span>;
  return (
    <span className={['live-fresh', f.expired ? 'is-expired' : ''].join(' ')}>
      <span className="live-fresh__words">
        {f.expired ? (
          <>
            <ClockAlert aria-hidden="true" />
            <span>
              <strong>Lineup out of date.</strong> Updated {ago}, waiting for newer news.
            </span>
          </>
        ) : (
          <span>Lineup updated {ago}</span>
        )}
      </span>
      <span className="live-fresh__line" aria-hidden="true" style={{ '--p': f.used } as CSSProperties}>
        <span className="live-fresh__fill" />
      </span>
    </span>
  );
}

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
  const fresh = useNewKeys(changes.map((c) => `live-row:${f.id}:${c.player.id}`));
  let enterIndex = 0;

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
          {SAID_BY_SECTION.has(f.status) ? null : <StatusChip tone={status.tone} label={status.label} size="sm" title={status.explain} />}
          {m.dataSource === 'DEMO' ? <DemoChip /> : null}
        </div>
      </header>

      <div className="live-card__lineup">
        <StatusChip
          tone={LINEUP_TONE[m.lineupStatus] ?? 'warning'}
          label={lineup.label}
          size="sm"
          title={lineup.explain}
        />
        <LineupFreshness updatedIso={m.lineupUpdatedAtUtc} kickoffIso={f.kickoffUtc} status={f.status} now={now} lineupExplain={lineup.explain} />
      </div>

      <dl className="live-card__formations" aria-label="Formations">
        <div>
          <dt>{f.homeTeam}</dt>
          <dd className={m.formationHome ? 'live-formation' : 'live-formation is-unknown'}>{m.formationHome ?? 'Not known yet'}</dd>
        </div>
        <div>
          <dt>{f.awayTeam}</dt>
          <dd className={m.formationAway ? 'live-formation' : 'live-formation is-unknown'}>{m.formationAway ?? 'Not known yet'}</dd>
        </div>
      </dl>

      <div className="live-card__changes">
        <h4 className="live-card__subtitle">Players in a new role</h4>
        {changes.length === 0 ? (
          <p className="muted">No role changes yet.</p>
        ) : (
          <ul className="live-roles">
            {changes.map(({ player, matchRole }) => {
              const big = isBigRoleChange(player.usualPosition, matchRole.position);
              const text = roleChangeText(player.usualPosition, matchRole.position) ?? 'Same role as usual';
              const certainty = CERTAINTY_INFO[matchRole.certainty];
              const isNew = fresh.has(`live-row:${f.id}:${player.id}`);
              const delay = isNew ? Math.min(enterIndex++ * STAGGER_STEP, STAGGER_CAP) : 0;
              return (
                <li
                  key={player.id}
                  className={['live-role', big ? 'is-big' : ''].join(' ')}
                  data-enter={isNew ? '' : undefined}
                  style={isNew ? ({ '--enter-delay': `${delay}ms` } as CSSProperties) : undefined}
                >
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
                      <span className="live-role__source">{matchRole.source}</span>
                    </p>
                  </div>
                  <StatusChip
                    tone={CERTAINTY_TONE[matchRole.certainty]}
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
  const now = useNow().getTime();

  if (fixtures.isPending) return <LoadingCards count={2} height="8rem" label="Loading matches" />;
  if (fixtures.data === undefined)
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
      <PageStack>
        <StaleNotice queries={[fixtures]} />
        <EmptyState
          icon={<Radar />}
          title="No matches being watched"
          description="When a match is coming up in a competition you follow, it shows up here with its lineups and any players in a new role."
        />
      </PageStack>
    );
  }

  const live = list.filter((m) => m.fixture.status === 'LIVE');
  // The feed can keep saying SCHEDULED for a while after kick-off, so the clock decides what is still to come.
  const scheduled = list.filter((m) => m.fixture.status === 'SCHEDULED');
  const upcoming = scheduled.filter((m) => Date.parse(m.fixture.kickoffUtc) > now);
  const due = scheduled.filter((m) => !upcoming.includes(m));
  const other = list.filter((m) => m.fixture.status !== 'LIVE' && m.fixture.status !== 'SCHEDULED');

  const group = (id: string, title: string, desc: string, items: MonitoredFixture[]) =>
    items.length > 0 ? (
      <Section id={id} title={title} description={desc}>
        <div className="live-grid">
          {items.map((m) => (
            <FixtureCard key={m.fixture.id} m={m} />
          ))}
        </div>
      </Section>
    ) : null;

  return (
    <PageStack>
      <StaleNotice queries={[fixtures]} />
      <p className="live-intro plate-band">
        These are the matches we watch. We look for players who play in an unusual role, for example a defender playing as a striker.
      </p>
      {group('live-now', 'Playing now', 'Matches that have kicked off.', live)}
      {group('live-due', 'Start time has passed', 'These matches should have started. We have not heard that they started.', due)}
      {group('live-upcoming', 'Coming up', 'Matches that have not started yet, soonest first.', upcoming)}
      {group('live-other', 'Finished or moved', 'Matches that are over, postponed or cancelled.', other)}
    </PageStack>
  );
}
