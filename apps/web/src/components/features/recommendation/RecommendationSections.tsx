/**
 * The four expandable parts of a pick: why, what could go wrong, the numbers,
 * model details. Plain words first; every number says what it means.
 */
import type { Evidence, Recommendation } from '../../../api/types';
import Decimal from 'decimal.js';
import { formatMoney, formatOdds, formatPercent, formatProbabilityPlain, timeAgo } from '../../../lib/format';
import { InfoTip } from '../../ui/InfoTip';
import { StatusChip } from '../../ui/StatusChip';
import { Meter } from '../common/Meter';
import { CONFIDENCE_FACTOR_NAME, DEVIG_METHOD_NAME, EVIDENCE_KIND, strategyName } from '../common/labels';
import { useNowEvery, useTimeZone } from '../common/hooks';
import { formatClock } from './recFormat';
import { TableScroll } from '../common/TableScroll';

function EvidenceItem({ item, now, timeZone }: { item: Evidence; now: Date; timeZone: string }) {
  const kind = EVIDENCE_KIND[item.kind] ?? { label: item.kind, explain: '' };
  const tone = item.kind === 'FACT' ? 'positive' : item.kind === 'INFERENCE' ? 'warning' : 'info';
  return (
    <li className="rec-evidence">
      <StatusChip tone={tone} label={kind.label} size="sm" title={kind.explain} />
      <div className="rec-evidence__body">
        <p className="rec-evidence__text">{item.text}</p>
        <p className="rec-evidence__meta">
          Source: {item.source} · {formatClock(item.observedAtUtc, timeZone)} ({timeAgo(item.observedAtUtc, now)})
        </p>
      </div>
    </li>
  );
}

export function WhyWePicked({ rec }: { rec: Recommendation }) {
  const now = useNowEvery(30_000);
  const timeZone = useTimeZone();
  const evidence = rec.tacticalChange.evidence;
  const facts = evidence.filter((e) => e.kind === 'FACT').length;
  const guesses = evidence.filter((e) => e.kind === 'INFERENCE').length;
  return (
    <div className="rec-section">
      {rec.reasons.length > 0 ? (
        <ul className="rec-list">
          {rec.reasons.map((r, i) => (
            <li key={i}>{r}</li>
          ))}
        </ul>
      ) : (
        <p>No reasons were sent with this pick.</p>
      )}
      <h4 className="rec-section__subtitle">Evidence</h4>
      <p className="rec-section__hint">
        <strong>Fact</strong> means a source reported it. <strong>Our guess</strong> means we worked it out, and it could be
        wrong. {evidence.length > 0 ? `This pick has ${facts} ${facts === 1 ? 'fact' : 'facts'} and ${guesses} ${guesses === 1 ? 'guess' : 'guesses'}.` : ''}
      </p>
      {evidence.length > 0 ? (
        <ul className="rec-evidence-list">
          {evidence.map((e, i) => (
            <EvidenceItem key={i} item={e} now={now} timeZone={timeZone} />
          ))}
        </ul>
      ) : (
        <p>No evidence items were sent.</p>
      )}
      <p className="rec-section__hint">
        Role info from {rec.matchRole.source}, {timeAgo(rec.matchRole.observedAtUtc, now)}: {rec.matchRole.roleDescription}
      </p>
    </div>
  );
}

export function WhatCouldGoWrong({ rec }: { rec: Recommendation }) {
  const timeZone = useTimeZone();
  return (
    <div className="rec-section">
      {rec.risks.length > 0 ? (
        <ul className="rec-list rec-list--risk">
          {rec.risks.map((r, i) => (
            <li key={i}>{r}</li>
          ))}
        </ul>
      ) : (
        <p>No specific risks were sent with this pick. Every bet can still lose.</p>
      )}
      <h4 className="rec-section__subtitle">This pick stops being valid if</h4>
      <ul className="rec-list">
        <li>It is not accepted before {formatClock(rec.expiresAtUtc, timeZone)}.</li>
        <li>The price drops more than your limit allows when we check it again. Then we ask you again first.</li>
        {rec.matchRole.certainty !== 'CONFIRMED' ? (
          <li>The official lineup shows the player in a different role than we think.</li>
        ) : null}
        <li>The bookmaker pauses or closes this bet.</li>
      </ul>
      <p className="rec-section__hint">
        Rules for how this bet is settled: {rec.market.settlementRules}
      </p>
    </div>
  );
}

export function TheNumbers({ rec }: { rec: Recommendation }) {
  const now = useNowEvery(30_000);
  const margin = rec.marginAdjustedProbability;
  const sortedFactors = [...rec.confidenceFactors].sort((a, b) => Number(b.weight) - Number(a.weight));
  return (
    <div className="rec-section">
      <dl className="rec-numbers">
        <div>
          <dt>
            Our estimate <InfoTip term="estimatedProbability" />
          </dt>
          <dd className="tabular">{formatProbabilityPlain(rec.estimatedProbability)}</dd>
        </div>
        <div>
          <dt>
            Our model and the market <InfoTip term="combinedChance" />
          </dt>
          <dd className="tabular">
            {rec.blendedProbability && rec.marketProbability
              ? `Our model ${formatPercent(rec.modelProbability, { dp: 0 })}, market ${formatPercent(rec.marketProbability, { dp: 0 })}, combined ${formatPercent(rec.blendedProbability, { dp: 0 })}`
              : 'Not combined: this pick uses one estimate as it is (see why we picked it).'}
          </dd>
        </div>
        <div>
          <dt>
            Bookmaker's price implies <InfoTip term="impliedProbability" />
          </dt>
          <dd className="tabular">{formatProbabilityPlain(rec.impliedProbability)}</dd>
        </div>
        <div>
          <dt>
            Price without the bookmaker's extra <InfoTip term="fairChance" />
          </dt>
          <dd className="tabular">
            {margin
              ? `${formatProbabilityPlain(margin)}${rec.devigMethod ? ` (margin removed with the ${DEVIG_METHOD_NAME[rec.devigMethod] ?? rec.devigMethod})` : ''}`
              : 'Not available: we need prices for every possible result to work this out.'}
          </dd>
        </div>
        <div>
          <dt>
            Expected return <InfoTip term="expectedValue" />
          </dt>
          <dd className="tabular">{formatPercent(rec.expectedValue, { dp: 0, signed: true })} per 1 {rec.proposedStake.currency} (estimate)</dd>
        </div>
      </dl>

      <h4 className="rec-section__subtitle">Prices at other bookmakers</h4>
      {rec.comparablePrices.length > 0 ? (
        <TableScroll label="Prices at other bookmakers">
          <table className="f-table">
            <caption className="visually-hidden">Prices for the same bet at other bookmakers</caption>
            <thead>
              <tr>
                <th scope="col">Bookmaker</th>
                <th scope="col" className="num">
                  Odds
                </th>
                <th scope="col" className="num">
                  Implied chance
                </th>
                <th scope="col">Status</th>
                <th scope="col">Checked</th>
              </tr>
            </thead>
            <tbody>
              {rec.comparablePrices.map((q, i) => (
                <tr key={`${q.bookmaker}-${i}`}>
                  <th scope="row">
                    {q.bookmaker}
                    {q.dataSource === 'DEMO' ? <span className="f-tag">Demo</span> : null}
                  </th>
                  <td className="num">{formatOdds(q.odds)}</td>
                  <td className="num">{formatPercent(new Decimal(1).dividedBy(q.odds), { dp: 0 })}</td>
                  <td>{q.marketStatus === 'OPEN' ? 'Open' : q.marketStatus === 'SUSPENDED' ? 'Paused' : 'Closed'}</td>
                  <td>{timeAgo(q.capturedAtUtc, now)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      ) : (
        <p>No other bookmaker prices for this bet yet.</p>
      )}

      <h4 className="rec-section__subtitle">What the confidence score is made of</h4>
      <p className="rec-section__hint">
        Each bar is one check, scored from 0 to 100. Bigger weight means it counts more. This is about trust in our numbers, not the
        chance of winning.
      </p>
      {sortedFactors.length > 0 ? (
        <div className="rec-factors">
          {sortedFactors.map((f) => (
            <Meter
              key={f.key}
              size="sm"
              tone="score"
              label={`${CONFIDENCE_FACTOR_NAME[f.key] ?? f.key} (weight ${Math.round(Number(f.weight) * 100)}%)`}
              valueText={`${f.score}/100`}
              percent={f.score}
              note={f.note}
            />
          ))}
        </div>
      ) : (
        <p>No breakdown was sent.</p>
      )}
    </div>
  );
}

export function ModelDetails({ rec }: { rec: Recommendation }) {
  const timeZone = useTimeZone();
  return (
    <div className="rec-section">
      <dl className="rec-numbers">
        <div>
          <dt>Strategies that found it</dt>
          <dd>
            {rec.strategies.length > 0 ? (
              <ul className="rec-plain-list">
                {rec.strategies.map((s) => (
                  <li key={`${s.key}@${s.version}`}>
                    {strategyName(s.key)} <span className="muted">version {s.version}</span>
                  </li>
                ))}
              </ul>
            ) : (
              'None listed'
            )}
          </dd>
        </div>
        <div>
          <dt>Model version</dt>
          <dd className="f-mono">{rec.modelVersion}</dd>
        </div>
        <div>
          <dt>Pick made</dt>
          <dd>{formatClock(rec.createdAtUtc, timeZone)}</dd>
        </div>
        <div>
          <dt>Proposed stake</dt>
          <dd className="tabular">{formatMoney(rec.proposedStake)} (estimate until accepted)</dd>
        </div>
        {rec.stakeExplanation ? (
          <div>
            <dt>How the stake was sized</dt>
            <dd>{rec.stakeExplanation}</dd>
          </div>
        ) : null}
        <div>
          <dt>Pick reference</dt>
          <dd className="f-mono">{rec.id}</dd>
        </div>
      </dl>
    </div>
  );
}
