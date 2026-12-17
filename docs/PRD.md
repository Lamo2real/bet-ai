# Product Requirements Document (PRD)

Status: **designed** (Stage 0). Last updated 2026-11-29.

Related documents: `docs/ARCHITECTURE.md` (source of truth for how the system is built), `docs/USER_JOURNEYS.md` (flows and wireframes), `docs/SECURITY.md`, `docs/TEST_PLAN.md`, `docs/ROADMAP.md`, `docs/DECISIONS/`. The shared API contract for every field named here is `backend/src/betai/core/schemas.py`.

## 1. Vision

bet-ai is a private web app that watches football matches, lineups, player roles and bookmaker prices. When a player is used in an unusual way (for example a centre-back starting as a striker) and the bookmaker's price for that player does not seem to reflect it, the app writes a **pick** (a recommendation) with the reasons, the risks and the numbers. The user reads the pick and presses **ACCEPT BET** or **DON'T BET**. The app never bets on its own.

In one sentence for a 12-year-old: *"The app spots footballers playing a surprising role, checks if the betting price looks too generous, explains why, and lets you say yes or no. It starts with pretend money."*

### 1.1 Principles

1. **The AI recommends, the human decides.** Only an authenticated click on ACCEPT BET can create a bet intent.
2. **Paper first.** Every account starts in PAPER mode (practice, no real money). LIVE mode (real money) is locked until Stage 7 and needs explicit approval.
3. **No invented data.** Until licensed feeds are connected, every record is fictional, carries `dataSource: "DEMO"` and shows a DEMO badge.
4. **Probability is not confidence.** Every pick shows both, labelled and explained separately.
5. **A click is not a bet.** Only a confirmed bookmaker acceptance is shown as "Bet placed" ("Paper bet placed" in paper mode).
6. **Plain words first, jargon second.** Every number has a "What does this mean?" explanation.

## 2. Personas

### 2.1 Primary: "The Owner" (one private user)

| Attribute | Detail |
| --- | --- |
| Who | The single private owner of the app. Follows football closely, knows player positions and tactics, bets occasionally on player markets. |
| Devices | Phone most of the time (checking picks before kick-off), laptop or large monitor for review and settings. |
| Goals | See only well-evidenced picks; understand why in under 30 seconds; decide with one click; know exactly what happened to every bet; track whether the strategy actually works. |
| Fears | Duplicate bets, bets placed at worse odds than seen, silent failures, losing track of exposure, being fooled by a confident-looking number. |
| Time zone | Europe/Stockholm by default (configurable). |

### 2.2 Secondary: "The Newcomer" (non-expert usability bar)

The app must also be usable by someone who has never bet before (the "12-year-old test"). This persona is a design constraint, not a target customer.

| Attribute | Detail |
| --- | --- |
| Knows | What football is. Not what "decimal odds", "expected value" or "exposure" mean. |
| Needs | Plain labels ("Chance it happens", "Price", "How much you could win"), a "What does this mean?" link next to every number, safe defaults, impossible-to-miss STOP button, clear words for every state. |
| Success | Can read a pick card aloud and explain it; can find and use STOP BETTING; can change the biggest allowed bet and understand the effect from the Fruit preview. |

### 2.3 Out of scope personas

Multiple paying customers, tipsters sharing picks, operators of a betting business. The architecture keeps account isolation so more users can be added later, but no multi-tenant SaaS features are built.

## 3. Goals and non-goals

### 3.1 Goals

| ID | Goal | Measure |
| --- | --- | --- |
| G-1 | Surface player-market picks backed by tactical evidence | Every pick has at least one FACT or INFERENCE evidence item, reasons and risks |
| G-2 | Make the decision fast and safe | Card readable in under 30 s; ACCEPT BET to result shown in under 2 s in paper mode |
| G-3 | Never place an unintended or duplicate bet | Zero duplicate intents per recommendation in tests and in operation |
| G-4 | Be honest about performance | Sample sizes and uncertainty shown; "too early to tell" below threshold |
| G-5 | Work on every screen size | Responsive suite passes at all viewports in section 9.1 |
| G-6 | Be understandable by a non-expert | Usability walkthrough by a non-expert completes the 5 core tasks without help |

### 3.2 Non-goals (for now)

- Match result, team goals, corners and cards markets (designed for later, not built).
- Automatic betting without a human click. This is never a goal.
- Tax calculation or jurisdiction-specific tax reports.
- A custom crypto wallet, storing seed phrases or private keys.
- Social features, tipster sharing, multi-tenant billing.
- Bypassing KYC, geoblocking or provider restrictions in any form.
- Native mobile apps (the responsive web app is installable as a PWA later, optional).

## 4. Scope

### 4.1 In scope: player props first

Markets in `MarketType`: `ANYTIME_GOALSCORER`, `PLAYER_SHOTS`, `PLAYER_SHOTS_ON_TARGET`, `PLAYER_ASSIST`, `PLAYER_PASSES`, `PLAYER_TACKLES`, only where trustworthy data and settlement definitions exist. Competitions are configurable, never hardcoded.

### 4.2 Stage mapping

| Area | Stage |
| --- | --- |
| Dashboard shell, auth, settings, DEMO data | 1 |
| Licensed football and odds feeds | 2 (needs paid provider approval) |
| First strategy skill (defender-to-attacker) | 3 |
| Probability, EV, confidence engine | 4 |
| Full inbox, ACCEPT BET and DON'T BET in paper mode, notifications | 5 |
| Backtesting, live paper trading | 6 |
| First real bookmaker adapter, LIVE mode | 7 (needs real-money approval) |
| More bookmakers, strategies, channels | 8 |

## 5. Status legend

| Status | Meaning |
| --- | --- |
| designed | Written down here and in diagrams; no code yet |
| implemented | Code exists and runs locally |
| tested | Automated tests cover the acceptance criteria and pass |
| mocked | Works only against DEMO data or the paper adapter; not verified against a real service |
| blocked | Waiting for credentials, a paid service, or a user approval |

All rows below are **designed** as of 2026-11-29 unless marked otherwise. The pydantic contract for the fields exists in `backend/src/betai/core/schemas.py` (implemented). Update the Status column when a stage lands; `docs/STATUS.md` holds the live per-feature view.

## 6. Functional requirements

Acceptance criteria use the same number as their requirement (AC-12 belongs to FR-12).

### 6.1 App shell and global safety

| FR | Requirement | Acceptance criteria | Status |
| --- | --- | --- | --- |
| FR-1 | All pages except the health check require sign-in (Cognito in AWS, dev auth locally). | AC-1: Unauthenticated requests to any `/v1` route except `/v1/health` return 401 with a plain message; the web app shows the sign-in screen. | designed |
| FR-2 | A DEMO badge is shown on every screen and on every DEMO record while any DEMO data is displayed. | AC-2: With seed data loaded, every page and every card, row and account shows a visible "DEMO" chip with an icon and text, and a tooltip "Made-up example data, not real prices". | designed |
| FR-3 | The current money mode is always visible: PAPER (practice, no real money) or LIVE (real money). | AC-3: A mode chip is visible in the top bar or navbar on every page at every viewport; LIVE uses a distinct icon and word, not colour alone. | designed |
| FR-4 | A global **STOP BETTING** switch is reachable from every page in at most 2 taps or clicks. | AC-4: Activating it calls `POST /v1/stop {stopped:true}`, shows a full-width "Betting is stopped" banner on every page, disables every ACCEPT BET button with the reason, and blocks submissions server-side (see FR-55). Turning it off needs a confirmation. | designed |
| FR-5 | Every number shown has a "What does this mean?" explanation in plain words. | AC-5: Each metric label has an info button that opens a short explanation with an example; keyboard and screen reader accessible. | designed |
| FR-6 | Errors are written for a non-expert and say what to do next. | AC-6: Every API error renders `ApiError.message`; no raw stack traces, codes shown only in a "Details" disclosure. | designed |
| FR-7 | First run shows "How it works in 4 steps" onboarding (see `docs/USER_JOURNEYS.md` section 6). | AC-7: Shown once on first sign-in, skippable, re-openable from More > Help; ends on the Picks inbox; explains PAPER mode and STOP BETTING. | designed |

### 6.2 Overview page (brief 7.1.1)

| FR | Requirement | Acceptance criteria | Status |
| --- | --- | --- | --- |
| FR-10 | Show total bankroll and account balances, labelled with currency and time of the balance. | AC-10: Values come from `Overview.bankroll` and accounts; each shows currency and "as of" time in the user's time zone; PAPER balances are labelled "Pretend money". | designed |
| FR-11 | Show open exposure (money currently at risk in open bets). | AC-11: Shows `Overview.openExposure` with the plain label "Money in open bets". | designed |
| FR-12 | Show counts of open bets and settled bets. | AC-12: Counts match `/v1/bets` filtered by state; tapping a count opens Bet History with that filter. | designed |
| FR-13 | Show profit/loss and ROI (yield). | AC-13: P&L shown with sign and word ("Up EUR 12.40" / "Down EUR 3.00"); ROI shows "Too early to tell (only 4 finished)" and no percentage when `roi` is null or fewer than 30 bets are finished (the same threshold as `sampleSizeWarning` on Performance). Rejected picks never count in P&L. | designed |
| FR-14 | Show recent recommendations. | AC-14: Up to 3 latest picks with status chip; "See all" opens the Picks inbox. | designed |
| FR-15 | Show system and data-feed health summary. | AC-15: One chip per feed from `Overview.feeds` (OK, DEGRADED, DOWN, NOT_CONFIGURED) with icon, word and last update; any non-OK feed links to System Health. | designed |

### 6.3 Picks inbox: AI Recommendations page (brief 7.1.2)

| FR | Requirement | Acceptance criteria | Status |
| --- | --- | --- | --- |
| FR-20 | The inbox is the central screen and lists picks newest first, waiting picks on top. | AC-20: Default filter `status=AWAITING_USER`; sort by kick-off then confidence; count badge on the Picks tab. | designed |
| FR-21 | Filters by competition, bookmaker, strategy, market, minimum confidence and status (`RecommendationFilter`). | AC-21: Each filter maps to a query param; active filters shown as removable chips; "Clear all"; filter state survives page reload (URL). | designed |
| FR-22 | Each card is concise by default with expandable deeper sections (evidence, model details, source history, confidence factors). | AC-22: Collapsed card fits one phone screen at 375 x 812 including both decision buttons; expanded sections are keyboard operable disclosures with `aria-expanded`. | designed |
| FR-23 | ACCEPT BET and DON'T BET are unmistakable. | AC-23: Two full-width (phone) or side-by-side (wider) buttons, at least 44 x 44 CSS px, distinct icon plus word, never colour alone; ACCEPT is never the default focus. | designed |
| FR-24 | Expired, invalidated, accepted and rejected picks are clearly marked and cannot be acted on. | AC-24: Buttons replaced by a status line ("This pick expired at 19:42, prices may have changed"). | designed |
| FR-25 | Loading, empty, error and disabled states exist (see `docs/USER_JOURNEYS.md` section 8). | AC-25: Skeleton cards while loading; empty state "No picks right now. The app is watching N matches."; error state with Retry; disabled state explains why (STOP on, limit reached). | designed |

### 6.4 Recommendation card fields (brief 2.2)

Each field maps to `Recommendation` in `backend/src/betai/core/schemas.py`. "C" = visible in collapsed card, "E" = in expanded section.

| FR | Field (plain label first) | Source field | View | Acceptance criteria | Status |
| --- | --- | --- | --- | --- | --- |
| FR-30 | Competition and match | `fixture.competition`, teams | C | AC-30: Shown as "Northbridge FC vs Eastvale Town, Demo League". | designed |
| FR-31 | Home and away teams | `fixture.homeTeam`, `fixture.awayTeam` | C | AC-31: Home listed first and labelled "(home)" in the expanded view. | designed |
| FR-32 | Kick-off time in the user's time zone | `fixture.kickoffUtc`, `appearance.timeZone` | C | AC-32: Rendered in the configured zone (default Europe/Stockholm) with relative time ("in 45 min"). | designed |
| FR-33 | Player name and usual position | `player.name`, `player.usualPosition` | C | AC-33: Position shown as words first ("Centre-back (CB)"). | designed |
| FR-34 | Position and role for this match | `matchRole.position`, `matchRole.roleDescription` | C | AC-34: "Playing as: Striker (ST), main target in the box". | designed |
| FR-35 | Is the lineup or role confirmed, inferred or uncertain | `matchRole.certainty` | C | AC-35: Chip with icon and word: Confirmed, Our guess (inferred), Unsure. | designed |
| FR-36 | What changed and the evidence | `tacticalChange.headline`, `tacticalChange.evidence[]` | C headline, E evidence | AC-36: Each evidence item labelled Fact, Our reading (inference), Statistic or Market, with source and time. | designed |
| FR-37 | The bet: market and exact selection | `market.label`, `market.line`, `market.selection` | C | AC-37: Exact text such as "Over 0.5 shots on target"; settlement rules in E. | designed |
| FR-38 | Bookmaker and current price (decimal odds) | `quote.bookmaker`, `quote.odds` | C | AC-38: "Price 5.00 at DemoBook Alpha", with "What is a price?" help. | designed |
| FR-39 | Prices elsewhere | `comparablePrices[]` | E | AC-39: Table of other sources with time; empty state "No other prices found". | designed |
| FR-40 | Our estimated chance it happens | `estimatedProbability` | C | AC-40: Shown as a percent ("28%") labelled "Our estimate". | designed |
| FR-41 | Chance the price suggests (raw implied probability) | `impliedProbability` | C | AC-41: "The price suggests 20%" with formula help `1 / price`. | designed |
| FR-42 | Market chance without bookmaker margin | `marginAdjustedProbability` | E | AC-42: Shown only when non-null; otherwise "Not available: we do not have every option of this market". | designed |
| FR-43 | Expected value and assumptions | `expectedValue` | C value, E assumptions | AC-43: "+40% expected value (an estimate, not a promise)"; assumptions listed in E. | designed |
| FR-44 | AI confidence 1 to 100 | `confidence`, `confidenceFactors[]` | C score, E factors | AC-44: Labelled "How solid is the evidence (1 to 100)", explicitly "not a chance of winning"; E shows the ten factors with score, weight and note. | designed |
| FR-45 | Proposed stake and potential return, marked as estimates | `proposedStake`, `potentialReturn` | C | AC-45: Labelled "Suggested bet" and "You could get back (estimate)" until accepted. | designed |
| FR-46 | Data freshness and last odds check | `freshness.*` | C last check, E all | AC-46: "Price checked 2 min ago"; stale values (past the freshness threshold) get a warning chip. | designed |
| FR-47 | Main reasons | `reasons[]` | C top 2, E all | AC-47: Bulleted plain sentences. | designed |
| FR-48 | Main risks, missing data, what would cancel the pick | `risks[]` | C top 1, E all | AC-48: Always at least one risk shown; never hidden behind expansion only. | designed |
| FR-49 | Expiry or revalidation status | `expiresAtUtc`, `status` | C | AC-49: Countdown "Expires in 12 min"; after expiry the card switches to FR-24 state without reload. | designed |

### 6.5 ACCEPT BET (brief 2.3, 12 steps)

Implemented in the backend execution service (`backend/src/betai/services/execution.py`) and the `betai.core` risk and state machine modules; flow in `docs/ARCHITECTURE.md` section 5.

| FR | Step | Acceptance criteria | Status |
| --- | --- | --- | --- |
| FR-50 | 1. Authenticate and authorise the user action. | AC-50: Request without a valid session or for another user's pick returns 401 or 404; nothing is created. | designed |
| FR-51 | 2. Retrieve the recommendation and original odds snapshot. | AC-51: Uses the immutable snapshot stored with the pick, not the latest quote. | designed |
| FR-52 | 3. Check the pick is still actionable and not expired. | AC-52: Expired or non-`AWAITING_USER` picks return `BLOCKED` with code `EXPIRED` or `NOT_ACTIONABLE`. | designed |
| FR-53 | 4. Re-fetch current odds and market status. | AC-53: A fresh quote is fetched via the adapter; `SUSPENDED` or `CLOSED` market returns `BLOCKED` code `MARKET_UNAVAILABLE`. | designed (paper adapter: mocked) |
| FR-54 | 5. Verify exact event, player, market, line, selection, bookmaker, settlement definition. | AC-54: Any mismatch returns `NEEDS_REAPPROVAL` with the changed term named. | designed |
| FR-55 | 6. Compare current odds with odds-movement tolerance (`picks.maxOddsMovement`). Also re-check global stop. | AC-55: Odds drop beyond tolerance returns `NEEDS_REAPPROVAL` with `newOdds`; global stop returns `BLOCKED` code `GLOBAL_STOP`. | designed |
| FR-56 | 7. Re-check balance and stake and exposure limits. | AC-56: Exceeding `maxStakePerBet`, `maxOpenExposure`, `maxDailyLoss` or `maxBetsPerDay` returns `BLOCKED` with the limit named in plain words. | designed |
| FR-57 | 8. Calculate the final stake using the user's rules (Python `Decimal`). | AC-57: Final stake follows `money.stake.method` and is capped by limits; never exceeds `seenStake` without re-approval. | designed |
| FR-58 | 9. If material terms changed, suspend submission and ask for renewed approval. | AC-58: `NEEDS_REAPPROVAL` shows a dialog "The price moved from 5.00 to 4.60. Accept the new price?" with ACCEPT NEW PRICE and DON'T BET; nothing was submitted. | designed |
| FR-59 | 10. Submit through the supported API (paper adapter until Stage 7). | AC-59: Intent passes `ACCEPTED_BY_USER` > `REVALIDATING` > `SUBMISSION_PENDING`; submission happens only inside the execution service. | designed (paper: mocked; live: blocked) |
| FR-60 | 11. Record actual response, accepted odds, stake, potential return, timestamp, platform reference and status. | AC-60: `BetIntent` fields populated and an append-only history entry and audit event written for each transition. | designed |
| FR-61 | 12. Update the dashboard and send a confirmation or failure notification. | AC-61: Inbox, Bets and Overview refresh; a `BET_ACCEPTED`, `BET_REJECTED` or `BET_FAILED` notification is created. | designed |
| FR-62 | Only a confirmed bookmaker acceptance shows "Bet placed" ("Paper bet placed" in paper mode). | AC-62: UI maps only `BOOKMAKER_ACCEPTED` (and later `SETTLED`) to that label; `SUBMISSION_PENDING` shows "Sending to bookmaker". | designed |
| FR-63 | Pending or unknown bookmaker status is shown exactly and blocks another submission until reconciled. | AC-63: `SUBMISSION_UNKNOWN` shows "We are not sure the bet went through. We are checking. Do not place it again elsewhere."; ACCEPT BET disabled for that pick. | designed |
| FR-64 | Duplicate bets are impossible. | AC-64: Same `idempotencyKey` returns the existing intent; DB unique constraint on live intents per recommendation; double click sends one request. | designed |
| FR-65 | In LIVE mode, ACCEPT BET opens a confirmation sheet with exact terms (event, player, selection, price, stake, bookmaker, "real money"). In PAPER mode one click is enough. | AC-65: LIVE sheet requires a second deliberate press of "Place real bet EUR 10.00"; Escape or Cancel submits nothing. | designed (LIVE: blocked) |

### 6.6 DON'T BET (brief 2.4)

| FR | Requirement | Acceptance criteria | Status |
| --- | --- | --- | --- |
| FR-70 | Record the rejection. | AC-70: `POST /v1/recommendations/:id/reject` sets status `REJECTED` and writes an audit event. | designed |
| FR-71 | Preserve the pick, original odds, probability, confidence, strategy signals and source timestamps. | AC-71: Snapshot rows are unchanged after rejection (immutability test). | designed |
| FR-72 | Continue market tracking where appropriate. | AC-72: Rejected picks keep receiving odds snapshots until kick-off. | designed |
| FR-73 | Record the eventual outcome for evaluation. | AC-73: Outcome stored after settlement and shown in Strategy Performance as "picks you skipped". | designed |
| FR-74 | Never place a bet. | AC-74: No bet intent row exists for a rejected pick. | designed |
| FR-75 | Optional rejection reason, never mandatory. | AC-75: Reason chips (Price too low, Don't trust the lineup, Too risky, Already bet, Other) plus optional note up to 500 characters; submitting without a reason works. | designed |
| FR-76 | Rejection never counts as a lost bet or in P&L. | AC-76: P&L and ROI exclude rejected picks (unit test on aggregation). | designed |
| FR-77 | Undo a rejection within 10 seconds while the pick is still valid. | AC-77: Toast "Pick skipped. Undo" for 10 s; undo restores `AWAITING_USER`. | designed |

### 6.7 Notifications (brief 2.5)

| FR | Requirement | Acceptance criteria | Status |
| --- | --- | --- | --- |
| FR-80 | In-app notifications always on (`alerts.inApp = true`). | AC-80: Bell with unread count; list at `/v1/notifications`; mark as read. | designed |
| FR-81 | Notify on a new high-quality pick (confidence at or above `minConfidenceToNotify`). | AC-81: `NEW_RECOMMENDATION` created only above threshold. | designed |
| FR-82 | Notify when a lineup or role change affects a pick. | AC-82: `LINEUP_CHANGE` links to the affected pick. | designed |
| FR-83 | Notify when odds move beyond the threshold. | AC-83: `ODDS_MOVED` with old and new price. | designed |
| FR-84 | Notify when a market is suspended or unavailable. | AC-84: `MARKET_SUSPENDED`; affected pick becomes INVALIDATED or shows a warning. | designed |
| FR-85 | Notify when a bet is accepted, rejected or fails. | AC-85: `BET_ACCEPTED`, `BET_REJECTED`, `BET_FAILED`. | designed |
| FR-86 | Notify when an account connection or data feed fails. | AC-86: `FEED_FAILURE`. | designed |
| FR-87 | Notify when a risk limit or the global stop triggers. | AC-87: `RISK_LIMIT`. | designed |
| FR-88 | Email, push and Telegram are optional, separately configurable channels. | AC-88: Each channel has its own toggle and test button; off by default. | designed (channels: blocked until Stage 8) |
| FR-89 | Notifications never contain secrets or sensitive account details. | AC-89: Unit test asserts no token, balance or account id patterns in notification bodies sent outside the app. | designed |

### 6.8 Live Matches page (brief 7.1.3)

| FR | Requirement | Acceptance criteria | Status |
| --- | --- | --- | --- |
| FR-90 | List matches being monitored. | AC-90: From `/v1/fixtures`, grouped by day in the user's time zone. | designed |
| FR-91 | Show confirmed and expected lineups. | AC-91: Each player tagged Confirmed, Our guess or Unsure. | designed |
| FR-92 | Show formation and role changes. | AC-92: Role changes highlighted with icon and text ("CB now playing ST"). | designed |
| FR-93 | Show relevant player statistics. | AC-93: Per-player key stats with sample size. | designed |
| FR-94 | Show odds movement. | AC-94: Simple line of price over time with text summary ("Price fell from 5.50 to 5.00 in 1 hour"); chart has a table alternative. | designed |

### 6.9 Connected Accounts page (brief 7.1.4)

| FR | Requirement | Acceptance criteria | Status |
| --- | --- | --- | --- |
| FR-100 | Show provider and display name. | AC-100: From `/v1/accounts`. | designed |
| FR-101 | Show connection status. | AC-101: CONNECTED, DISCONNECTED, ERROR, PENDING_CREDENTIALS, DEMO with icon and word. | designed |
| FR-102 | Show supported capabilities per provider. | AC-102: Capability grid (Prices, Player bets, Balance, Bet history, Place bets, Status check) with SUPPORTED, NOT_SUPPORTED, PARTNER_ONLY, UNVERIFIED, PENDING_CREDENTIALS. | designed |
| FR-103 | Show account currency, balance and timestamp. | AC-103: Balance, available balance and open exposure shown separately with "as of" time. | designed |
| FR-104 | Show open bets and account history where supported. | AC-104: Hidden with explanation when the capability is not supported. | designed |
| FR-105 | Reconnect and revoke controls. | AC-105: Revoke asks for confirmation and deletes the stored secret reference; credentials are never entered or shown in the browser beyond the provider's own flow. | designed (real providers: blocked) |

### 6.10 Bet History page (brief 7.1.5)

| FR | Requirement | Acceptance criteria | Status |
| --- | --- | --- | --- |
| FR-110 | Show accepted bets, pending submissions, rejected or failed submissions, open bets and settled bets. | AC-110: Tabs or filter chips per group mapped from `BetIntentState`. | designed |
| FR-111 | Show actual odds, stake, result, return and platform reference. | AC-111: `acceptedOdds` shown when set, otherwise "Not confirmed yet"; reference copyable. | designed |
| FR-112 | Paper and live bets are clearly separated. | AC-112: A mode filter appears once both paper and live bets exist; totals never mix modes. | designed |
| FR-113 | Table on desktop, cards on phone. | AC-113: Below 768 px each bet is a card; no horizontal page scroll at any tested width. | designed |
| FR-114 | Bet detail shows full state history. | AC-114: Timeline of `history[]` with plain words per state. | designed |

### 6.11 Strategy Performance page (brief 7.1.6)

| FR | Requirement | Acceptance criteria | Status |
| --- | --- | --- | --- |
| FR-120 | Results by strategy and market. | AC-120: From `/v1/performance`; filter by market, competition, bookmaker, confidence band, period. | designed |
| FR-121 | Calibration. | AC-121: Reliability chart (predicted vs actual per bucket) with table alternative and Brier score explained. | designed |
| FR-122 | Sample sizes. | AC-122: Every figure shows n; `sampleSizeWarning` shows "Too early to tell (only 14 settled)". | designed |
| FR-123 | ROI and closing-line value. | AC-123: Shown with uncertainty interval where computable; CLV only where valid closing odds exist. | designed |
| FR-124 | Historical recommendation outcomes, including skipped picks. | AC-124: Accepted and rejected picks both listed with outcome; rejected excluded from P&L. | designed |

### 6.12 Settings (brief 7.1.7): the orchard model

Settings are organised as an **orchard** so a non-expert never faces one long list:

| Level | Meaning | Example |
| --- | --- | --- |
| Orchard | Category (4 in total) | 1 Money and safety |
| Tree | Topic inside a category | Limits |
| Branch | Group of related controls | Per bet |
| Leaf | One setting | Biggest single bet |
| Fruit | Plain-language effect preview under the leaf | "With this, the biggest single bet is EUR 10.00." |

```mermaid
flowchart LR
  S[Settings] --> O1[1 Money and Safety]
  S --> O2[2 Picks and Strategy]
  S --> O3[3 Accounts and Alerts]
  S --> O4[4 Look and Feel]
  O1 --> T11[Mode] --> B111[Money mode] --> L1[Leaf: PAPER or LIVE]
  O1 --> T12[Stake size] --> B121[Method] --> L2[Leaf: Fixed, Percent, Fractional Kelly]
  O1 --> T13[Limits] --> B131[Per bet] --> L3[Leaf: Biggest single bet]
  L3 -.-> F3([Fruit: the biggest single bet is EUR 10.00])
  O1 --> T14[Emergency] --> B141[Stop] --> L4[Leaf: STOP BETTING]
```

| FR | Requirement | Acceptance criteria | Status |
| --- | --- | --- | --- |
| FR-130 | Four orchards with trees, branches and leaves as in the table below. | AC-130: Every field of `Settings` is reachable as exactly one leaf; no leaf exists without a schema field (except account connections, which link to the Accounts page). | designed |
| FR-131 | Every leaf shows a Fruit preview that updates live as the value changes. | AC-131: Changing "Biggest single bet" from 10 to 25 updates the Fruit text before saving. | designed |
| FR-132 | Breadcrumb always visible (Settings > Money and safety > Limits > Per bet). | AC-132: Breadcrumb present at all widths; on phone it collapses to "Back to Limits". | designed |
| FR-133 | Search across all leaves by plain words and synonyms ("stop", "max bet", "dark"). | AC-133: Results show the leaf with its breadcrumb; selecting jumps and focuses it. | designed |
| FR-134 | "Reset this branch to safe values". | AC-134: Calls `POST /v1/settings/reset` for the orchard section (or patches the branch), with confirmation listing what changes. | designed |
| FR-135 | Undo after every change. | AC-135: Toast "Saved. Undo" for 10 s restores the previous value via PATCH. | designed |
| FR-136 | Dangerous changes need confirmation stating the effect (raising limits, switching to LIVE, turning STOP off, disabling all alerts). | AC-136: Confirmation dialog repeats the Fruit text and requires an explicit button press. | designed |
| FR-137 | Server validates the whole settings object after every patch. | AC-137: Invalid patch returns 400 with a plain message; nothing partially saved. | designed |
| FR-138 | Switching to LIVE mode is locked until Stage 7 and explicit user enablement. | AC-138: Leaf shows "Locked: real-money betting is not enabled yet" with a link to why. | blocked |

Leaf map (Orchard > Tree > Branch > Leaf, with schema path):

| Orchard | Tree | Branch | Leaf | Schema path | Fruit example |
| --- | --- | --- | --- | --- | --- |
| 1 Money and safety | Mode | Money mode | Betting mode | `money.mode` | "Paper bets: practice, no real money." |
| 1 Money and safety | Mode | Currency | Currency | `money.currency` | "Amounts are shown in EUR." |
| 1 Money and safety | Stake size | Method | How the bet size is chosen | `money.stake.method` | "Every bet is the same fixed amount." |
| 1 Money and safety | Stake size | Amounts | Fixed amount / Percent of bankroll / Kelly fraction | `money.stake.*` | "With EUR 500 paper money, each bet is EUR 10.00." |
| 1 Money and safety | Stake size | Method | Round bets down | `money.stake.roundTo` | "Bets are rounded down to steps of EUR 5.00." |
| 1 Money and safety | Limits | Per bet | Biggest single bet | `money.limits.maxStakePerBet` | "The biggest single bet is EUR 10.00." |
| 1 Money and safety | Limits | Per bet | Biggest bet as a share of my money | `money.limits.maxStakePercentOfBankroll` | "One bet can use at most 1.00% of your money." |
| 1 Money and safety | Limits | Totals | Most money in open bets / Daily loss limit / Bets per day | `money.limits.*` | "After losing EUR 30.00 today, betting pauses until tomorrow." |
| 1 Money and safety | Emergency | Stop | STOP BETTING | `money.globalStop` | "No new bets can be placed while this is on." |
| 2 Picks and strategy | Quality bar | Thresholds | Minimum confidence / Minimum expected value | `picks.minConfidence`, `picks.minExpectedValue` | "You will only see picks with evidence score 70 or more." |
| 2 Picks and strategy | Price safety | Movement | Price drop allowed before asking again | `picks.maxOddsMovement` | "If 5.00 drops below 4.85, we ask you again." |
| 2 Picks and strategy | Price safety | Age | Oldest pick allowed | `picks.maxRecommendationAgeMinutes` | "Picks older than 30 minutes expire." |
| 2 Picks and strategy | What to watch | Coverage | Competitions / Markets / Bookmakers | `picks.competitions`, `picks.markets`, `picks.bookmakers` | "Watching 2 competitions and 3 bet types." |
| 2 Picks and strategy | Strategies | Skills | One toggle per strategy skill | `picks.strategies` | "Defender-to-attacker is on." |
| 3 Accounts and alerts | Accounts | Connections | Link to Connected Accounts | (own endpoint) | "1 account connected (DEMO)." |
| 3 Accounts and alerts | Alerts | When to tell me | Trigger toggles and minimum confidence to notify | `alerts.triggers.*`, `alerts.minConfidenceToNotify` | "You will be told about new picks scoring 80 or more." |
| 3 Accounts and alerts | Alerts | Where to tell me | In-app (always); email, push and Telegram shown locked as "Coming later" | `alerts.inApp`, `alerts.channels.*` | "Alerts appear in the app only." |
| 4 Look and feel | Background | Picture | Built-in backdrop or your own image | `appearance.background` | "Using your own picture." |
| 4 Look and feel | Background | Readability | Darken background | `appearance.backgroundDim` | "Background darkened 30% so text stays easy to read." |
| 4 Look and feel | Glass | Effect | Full, Lite, Off | `appearance.glass` | "Lite glass: soft blur, no bending." |
| 4 Look and feel | Text and motion | Size | Text size 100, 115, 130% | `appearance.textScale` | "Text is 15% larger." |
| 4 Look and feel | Text and motion | Motion | System, Reduced, Full | `appearance.motion` | "Animations follow your device setting." |
| 4 Look and feel | Time | Zone | Time zone | `appearance.timeZone` | "Kick-off times shown in Stockholm time." |
| 4 Look and feel | Numbers | Odds format | Decimal (only option for now) | `appearance.oddsFormat` | "Prices shown like 5.00." |

### 6.13 Custom background image

| FR | Requirement | Acceptance criteria | Status |
| --- | --- | --- | --- |
| FR-150 | Five built-in generated backdrops (Stripes, City, Silk, Ember, Code) plus the user's own image (`CUSTOM`) and the user's own colours, one to three blended (`COLOR`, saved on the device, with a remove button). | AC-150: Picker shows live thumbnails; selection applies instantly. | designed |
| FR-151 | After an update the app opens a "What's new" box in plain words (new, better, removed, fixed). "Show me" opens each page and lights up the new thing, which keeps a "New" mark until it is used. The history is on the Help page. The "new version" card names the release before the person updates. | AC-151: A person who last saw an older release sees the box once; a first visit shows nothing; every visible change has an entry in `releases.json`. | designed |
| FR-151 | Own image is chosen from the device, stored only on that device (IndexedDB via `idb-keyval`), never uploaded. | AC-151: No network request carries the image; clearing site data reverts to the default backdrop with a notice. | designed |
| FR-152 | Accept JPEG, PNG and WebP up to 15 MB; downscale to at most 3840 px on the long edge before storing. | AC-152: Other types or larger files show a plain error ("That picture is too big. Choose one smaller than 15 MB."). | designed |
| FR-153 | A dim slider (0 to 80, default 30) keeps text readable over any image. Page headers, intros, section titles and the mode chips sit on a dark glass plate, never on the bare backdrop. When a custom picture is saved its average and 95th percentile brightness are measured (canvas downsample) and the darkening is raised automatically for bright pictures. The slider says "Auto-adjusted for a bright picture" and offers "Use my setting instead". | AC-153: With a near-white picture and a black and white checkerboard at the default dim of 30, headings, eyebrow, intros, chips and card labels measure at least 4.5:1 (3:1 for the large page title) against the pixels behind them; the Fruit warns when dim is below 20. | designed |
| FR-154 | Focal point and fit (cover or contain) on phone and desktop. | AC-154: Image never causes horizontal scroll and is fixed behind content. | designed |

### 6.14 Navigation

| FR | Requirement | Acceptance criteria | Status |
| --- | --- | --- | --- |
| FR-160 | Phones (below 768 px) use a glass **bottom navbar** with Home, Picks, Bets, Live, More. No sidebar on phones. | AC-160: Navbar fixed to the bottom, respects safe-area insets, each tab at least 48 px tall with icon and text label; active tab marked by shape and `aria-current`, not colour alone. | designed |
| FR-161 | "More" opens a sheet with Accounts, Performance, Settings, System Health, Help, STOP BETTING. | AC-161: Sheet is a focus-trapped dialog, closes with Escape and swipe down, and has a visible Close button. | designed |
| FR-162 | Tablets (768 to 1279 px) use a compact glass rail with icons and short labels. | AC-162: All 8 pages reachable from the rail; labels visible, not tooltip only. | designed |
| FR-163 | Desktops (1280 px and up) use a glass sidebar. | AC-163: Sidebar can collapse to the rail; collapsed state remembered per device. | designed |
| FR-164 | The bottom navbar never covers content or decision buttons. | AC-164: Page has bottom padding equal to navbar height plus safe area; sticky ACCEPT and DON'T BET bar sits above the navbar. | designed |

### 6.15 Liquid-glass visual style

| FR | Requirement | Acceptance criteria | Status |
| --- | --- | --- | --- |
| FR-170 | Panels, navbar, rail, sidebar, sheets and cards use liquid glass: real refraction via SVG `feDisplacementMap` in `backdrop-filter` on Chromium, with a lit 1 px rim and slight chromatic edge (ADR 0008). | AC-170: In Chromium the backdrop visibly bends at panel edges; in Safari and Firefox panels fall back to `blur() saturate()`. | designed |
| FR-171 | User-selectable intensity: Full, Lite, Off. | AC-171: Off renders solid near-black navy panels with full contrast. | designed |
| FR-172 | `prefers-reduced-transparency` forces Lite; `prefers-reduced-motion` disables glass animations. | AC-172: Emulated media features in Playwright show the forced mode. | designed |
| FR-173 | Visual language: near-black navy base, one orange accent, white text, two self-hosted typefaces: Instrument Serif for the name and the sign-in titles, Geist for everything else (figures in Geist with tabular figures). | AC-173: Design tokens defined once; no other accent colour used for actions. | designed |
| FR-174 | Glass never reduces text contrast below WCAG AA. | AC-174: Text sits on a tinted layer inside the glass; automated contrast checks pass on all built-in backdrops. | designed |

### 6.16 System Health page (brief 7.1.8)

| FR | Requirement | Acceptance criteria | Status |
| --- | --- | --- | --- |
| FR-140 | Feed connectivity and freshness. | AC-140: From `HealthReport.feeds` with last update and status. | designed |
| FR-141 | API errors, queue depth, failed jobs. | AC-141: Counters with time window; DLQ count highlighted when above 0. In local dev shown as "Not available locally". | designed |
| FR-142 | Model version. | AC-142: `HealthReport.modelVersion` shown. | designed |
| FR-143 | Integration capability status. | AC-143: Same grid as FR-102 for all providers. | designed |
| FR-144 | Audit events. | AC-144: Latest events (actor, action, time, detail) with redacted details. | designed |

## 7. Notifications behaviour summary

In-app first. A notification has a plain title ("New pick: Northbridge FC defender playing up front"), a short body without secrets, a link to the pick or bet, and a read state. Quiet hours and batching are Stage 8 options.

## 8. Data rules visible to the user

- Times stored in UTC, shown in the configured zone.
- Money, odds and probabilities are decimal strings computed with Python `Decimal` (serialised as strings). Percentages are rounded only for display.
- DEMO data uses fictional clubs, players and bookmakers ("Northbridge FC", "DemoBook Alpha") and must never be presented as a real price.

## 9. Non-functional requirements

### 9.1 Responsive (brief section 8)

| NFR | Requirement | Acceptance criteria | Status |
| --- | --- | --- | --- |
| NFR-1 | Fluid layout tested at phones **320, 360, 375, 390, 414, 430, 480 px**; tablets **600, 768, 820, 834, 1024, 1180 px**; laptops and desktops **1280, 1366, 1440, 1536, 1728, 1920, 2560, 3840 px**. | AC-N1: Playwright suite (`apps/web/e2e`) passes at every width: no unintended horizontal scroll, no clipped text, no overlapping controls, navigation reachable, ACCEPT BET and DON'T BET visible and usable, tables adapt. | designed |
| NFR-2 | Portrait and landscape, intermediate widths, unusual aspect ratios, browser zoom up to 200% and text size 130%. | AC-N2: Landscape phone (for example 812 x 375), 200% zoom emulation and text scale 130 pass the same checks. | designed |
| NFR-3 | Touch targets comfortably usable. | AC-N3: Interactive targets at least 24 x 24 CSS px (WCAG 2.5.8) everywhere and at least 44 x 44 for decision buttons and navbar tabs. | designed |
| NFR-4 | Loading, error, empty, disabled and confirmation states designed for every page. | AC-N4: Each state has a story in component tests and appears in `docs/USER_JOURNEYS.md`. | designed |

### 9.2 Accessibility (WCAG 2.2 AA)

| NFR | Requirement | Acceptance criteria | Status |
| --- | --- | --- | --- |
| NFR-10 | Contrast: text 4.5:1, large text and UI components 3:1, on every glass level and backdrop. | AC-N10: Automated contrast checks on built-in backdrops; manual check with a custom image at default dim. | designed |
| NFR-11 | Full keyboard operation, visible focus that is never hidden by the navbar or sticky bars (2.4.11). | AC-N11: Tab through every page; focused element always at least partly visible. | designed |
| NFR-12 | Status never by colour alone (1.4.1). | AC-N12: Every chip has icon plus word. | designed |
| NFR-13 | Screen reader support: landmarks, headings, labelled controls, live region for bet results. | AC-N13: Accept result announced via `aria-live="polite"`; errors via `role="alert"`. | designed |
| NFR-14 | No dragging-only interactions (2.5.7); sliders also accept typed values and buttons. | AC-N14: Dim slider and stake inputs have number inputs. | designed |
| NFR-15 | Consistent help location (3.2.6), no redundant entry (3.3.7), accessible authentication without cognitive tests (3.3.8). | AC-N15: Help in More menu on phone and sidebar footer on desktop; Cognito hosted UI allows password managers and paste. | designed |
| NFR-16 | Reflow at 320 CSS px and 200% zoom (1.4.10), text spacing (1.4.12), reduced motion and reduced transparency respected. | AC-N16: Covered by NFR-1 and NFR-2 suites. | designed |

### 9.3 Performance

| NFR | Requirement | Target |
| --- | --- | --- |
| NFR-20 | Largest Contentful Paint on a mid-range phone over 4G | under 2.5 s |
| NFR-21 | Interaction to Next Paint | under 200 ms |
| NFR-22 | Initial JavaScript (gzipped) | under 250 KB; routes lazy loaded |
| NFR-23 | API read endpoints p95 (warm Lambda) | under 300 ms |
| NFR-24 | ACCEPT BET to visible result in paper mode p95 | under 2 s |
| NFR-25 | Glass rendering does not drop scroll below 50 fps on a mid-range phone; Lite fallback triggers automatically if it does | measured in manual perf pass |

### 9.4 Security, privacy and reliability

| NFR | Requirement | Reference |
| --- | --- | --- |
| NFR-30 | Strong authentication, least privilege, secrets only in Secrets Manager, no secrets in the browser, TLS everywhere, audit log, redaction | `docs/SECURITY.md` |
| NFR-31 | Global stop enforced inside the execution path, not only in the UI | `docs/SECURITY.md` section 5 |
| NFR-32 | Backups with point-in-time restore in AWS; tested restore procedure | `docs/OPERATIONS.md` |
| NFR-33 | No personal data beyond the owner's account; notification bodies contain no sensitive details | FR-89 |
| NFR-34 | Feed outages degrade gracefully: stale data downgrades or blocks picks, never silently used | `docs/OPERATIONS.md` runbooks |

## 10. Definition of done (per feature)

A feature is done only when its requirements are here, it is implemented, automated tests cover its AC, the responsive suite passes, errors and edge cases are handled, security is considered, docs are updated, and its real integration status is honestly reported (mocked is not live).

## 11. Open questions (need the user)

See `docs/ROADMAP.md` section 4: paid data and odds providers, AWS spend and deploy, real-money enablement, bookmaker account eligibility.
