# User Journeys, Sitemap and Wireframes

Status: **designed** (Stage 0). Last updated 2026-11-29. Requirements referenced as FR-x are in `docs/PRD.md`.

All diagrams are Mermaid. Wireframes are ASCII art: they show layout and wording, not final visuals. Final visuals follow the liquid-glass design (ADR 0008): near-black navy base, one orange accent, white text, glass panels. All example data is fictional DEMO data.

## 1. Sitemap

```mermaid
flowchart TB
  ROOT((bet-ai)) --> SIGN[Sign in]
  ROOT --> ONB[First run: How it works in 4 steps]
  ROOT --> HOME[Home: Overview]
  ROOT --> PICKS[Picks: AI Recommendations inbox]
  ROOT --> BETS[Bets: Bet History]
  ROOT --> LIVE[Live: Live Matches]
  ROOT --> MORE[More]
  PICKS --> PDET[Pick detail: expanded card]
  PDET --> REAP[Re-approval dialog: price moved]
  PDET --> LCONF[LIVE confirmation sheet, Stage 7]
  BETS --> BDET[Bet detail: state timeline]
  LIVE --> MDET[Match detail: lineups, roles, odds movement]
  MORE --> ACC[Connected Accounts]
  MORE --> PERF[Strategy Performance]
  MORE --> SET[Settings]
  MORE --> HEALTH[System Health]
  MORE --> HELP[Help and glossary]
  MORE --> STOP[STOP BETTING]
  SET --> O1[1 Money and Safety]
  SET --> O2[2 Picks and Strategy]
  SET --> O3[3 Accounts and Alerts]
  SET --> O4[4 Look and Feel]
  ROOT --> NOTIF[Notifications panel]
```

Phone bottom navbar: **Home, Picks, Bets, Live, More**. Tablet rail and desktop sidebar show all eight pages directly (Overview, Picks, Live, Accounts, Bets, Performance, Settings, System Health) plus Help and STOP BETTING.

## 2. Main journey (brief 2.1)

```mermaid
flowchart TD
  A[Fixture detected] --> B[Lineup and match context collected]
  B --> C[Tactical role analysed]
  C --> D[Strategy skills evaluated]
  D -->|all skills abstain| X1[No pick. Keep watching]
  D -->|signal| E[Player markets retrieved]
  E --> F[Probability and value calculated]
  F -->|below thresholds or INSUFFICIENT DATA| X2[No pick. Stored for evaluation]
  F -->|passes thresholds| G[Recommendation ranked]
  G --> H[Notification sent]
  H --> I[User reviews the pick card]
  I -->|ACCEPT BET| J[Revalidate odds, terms and limits]
  I -->|"DON'T BET"| K[Rejection recorded, tracking continues]
  J -->|terms moved| I
  J -->|blocked| L[Plain reason shown, nothing submitted]
  J -->|ok| M[Submitted via adapter, paper now]
  M --> N[Execution result recorded]
  K --> O[Outcome recorded at settlement]
  N --> P[Dashboard and performance updated]
  O --> P
```

## 3. Accept and reject state diagram (what the user sees)

```mermaid
stateDiagram-v2
  [*] --> Waiting: pick created
  Waiting: Waiting for you (AWAITING_USER)
  Waiting --> Checking: ACCEPT BET
  Checking: Checking price and limits (REVALIDATING)
  Checking --> PriceMoved: terms changed
  PriceMoved: Price moved, ask again
  PriceMoved --> Checking: ACCEPT NEW PRICE
  PriceMoved --> Skipped: DON'T BET
  Checking --> Blocked: limit, STOP or expired
  Blocked: Not placed (reason shown)
  Checking --> Sending: all checks pass
  Sending: Sending to bookmaker (SUBMISSION_PENDING)
  Sending --> Placed: bookmaker confirms
  Placed: BET ACCEPTED / PAPER BET PLACED
  Sending --> Refused: bookmaker refuses
  Refused: Bookmaker said no
  Sending --> Unsure: timeout or unclear
  Unsure: Not sure it went through, checking (SUBMISSION_UNKNOWN)
  Unsure --> Placed: reconciled
  Unsure --> Refused: reconciled
  Unsure --> Blocked: reconciled, never placed
  Waiting --> Skipped: DON'T BET
  Skipped: Skipped (REJECTED), undo for 10 s
  Skipped --> Waiting: Undo
  Waiting --> Expired: time runs out
  Expired: Expired
  Placed --> Settled: match finished
  Settled: Won, lost or void
  Settled --> [*]
  Refused --> [*]
  Blocked --> [*]
  Expired --> [*]
  Skipped --> [*]
```

## 4. Settings navigation journey (orchard model)

```mermaid
flowchart LR
  A[Open Settings] --> B{Know the setting name?}
  B -->|yes| S[Search: type 'max bet'] --> R[Result shows breadcrumb<br/>Money and Safety > Limits > Per bet] --> L
  B -->|no| O[Pick an Orchard<br/>1 Money and Safety] --> T[Pick a Tree<br/>Limits] --> BR[Pick a Branch<br/>Per bet] --> L[Leaf: Biggest single bet]
  L --> F[Fruit updates live<br/>The biggest single bet is EUR 25.00]
  F --> D{Dangerous change?<br/>raising a limit}
  D -->|yes| C[Confirm dialog repeats the Fruit] --> SV
  D -->|no| SV[Saved]
  SV --> U[Toast: Saved. Undo for 10 s]
  U -->|Undo| L
  L --> RS[Reset this branch to safe values] --> C2[Confirm lists changes] --> SV
```

## 5. Onboarding: "How it works in 4 steps"

```mermaid
flowchart LR
  S1["1. We watch matches<br/>The app looks for players in a surprising role"] --> S2["2. We check the price<br/>If the bookmaker price looks too generous, you get a pick"]
  S2 --> S3["3. You decide<br/>ACCEPT BET or DON'T BET. Nothing happens without you"]
  S3 --> S4["4. Pretend money first<br/>Every bet is PAPER until you choose otherwise. STOP BETTING is always one tap away"]
  S4 --> END[Go to my picks]
  S1 -. Skip .-> END
```

Each step is one screen with a short sentence, a simple illustration and Next / Skip. Shown once, re-openable from Help (FR-7).

## 6. Responsive layout rules

| Width | Navigation | Content |
| --- | --- | --- |
| Below 768 px (phones) | Glass bottom navbar: Home, Picks, Bets, Live, More | One column; sticky decision bar above the navbar; tables become cards |
| 768 to 1279 px (tablets) | Glass rail with icons and short labels | One or two columns; card list plus detail on 1024 and up |
| 1280 px and up (desktops) | Glass sidebar, collapsible to the rail | Two or three columns; max content width 1600 px, centred at 2560 and 3840 |

## 7. Wireframes

Legend: `[ ]` button, `( )` chip, `▸` collapsed disclosure, `▾` expanded disclosure, `ⓘ` "What does this mean?", `◉` active tab.

### 7.1 Overview

**Phone (375 px)**

```text
┌───────────────────────────────────┐
│ bet-ai      (DEMO) (PAPER)  🔔 2  │
├───────────────────────────────────┤
│ PRETEND MONEY                   ⓘ │
│ EUR 500.00                        │
│ as of 18:02                       │
├─────────────────┬─────────────────┤
│ MONEY IN BETS ⓘ │ PROFIT / LOSS ⓘ │
│ EUR 20.00       │ Up EUR 12.40    │
├─────────────────┼─────────────────┤
│ OPEN BETS       │ SETTLED BETS    │
│ 2               │ 9               │
├─────────────────┴─────────────────┤
│ RETURN ON BETS ⓘ                  │
│ Too early to tell (9 settled)     │
├───────────────────────────────────┤
│ LATEST PICKS            See all > │
│ • Northbridge FC: K. Varga  (Wait)│
│ • Eastvale Town: P. Mott  (Placed)│
├───────────────────────────────────┤
│ DATA FEEDS                        │
│ (✓ OK) Demo lineups               │
│ (! Slow) Demo odds  > details     │
├───────────────────────────────────┤
│  ◉Home   Picks   Bets  Live  More │
│   ⌂      ★3      ≡     ▶     ⋯    │
└───────────────────────────────────┘
```

**Tablet (820 px, rail)**

```text
┌────┬──────────────────────────────────────────────┐
│ ⌂  │ Overview            (DEMO) (PAPER)    🔔 2   │
│Home├───────────────┬───────────────┬──────────────┤
│ ★  │ PRETEND MONEY │ MONEY IN BETS │ PROFIT/LOSS  │
│Pick│ EUR 500.00    │ EUR 20.00     │ Up EUR 12.40 │
│ ▶  ├───────────────┴───────┬───────┴──────────────┤
│Live│ LATEST PICKS          │ DATA FEEDS           │
│ ◎  │ • K. Varga  (Wait)    │ (✓ OK) Demo lineups  │
│Acct│ • P. Mott   (Placed)  │ (! Slow) Demo odds   │
│ ≡  │                       │                      │
│Bets│                       │                      │
│ ▲  │                       │                      │
│Perf│                       │                      │
│ ⚙  │                       │                      │
│Set │                       │                      │
│ ♥  │                       │                      │
│Hlth│                       │                      │
│ ■  │                       │                      │
│STOP│                       │                      │
└────┴───────────────────────┴──────────────────────┘
```

**Desktop (1440 px, sidebar)**

```text
┌──────────────────┬──────────────────────────────────────────────────────────────┐
│ bet-ai           │ OVERVIEW                          (DEMO) (PAPER)   🔔 2  Me ▾ │
│                  ├───────────────┬───────────────┬───────────────┬──────────────┤
│ ⌂ Overview       │ PRETEND MONEY │ MONEY IN BETS │ PROFIT / LOSS │ RETURN       │
│ ★ Picks      3   │ EUR 500.00    │ EUR 20.00     │ Up EUR 12.40  │ Too early    │
│ ▶ Live matches   │ as of 18:02   │ 2 open bets   │ 9 settled     │ to tell      │
│ ◎ Accounts       ├───────────────┴───────────────┴──────┬────────┴──────────────┤
│ ≡ Bet history    │ LATEST PICKS                 See all │ DATA FEEDS            │
│ ▲ Performance    │ Northbridge FC vs Eastvale Town      │ (✓ OK) Demo lineups   │
│ ⚙ Settings       │ K. Varga, CB playing ST    (Waiting) │ 2 min ago             │
│ ♥ System health  │ Over 0.5 shots on target  Price 5.00 │ (! Slow) Demo odds    │
│                  │ ──────────────────────────────────── │ 9 min ago  > details  │
│ ? Help           │ Westmoor Rovers vs Harbour City      │                       │
│ ┌──────────────┐ │ P. Mott, LB playing LW     (Placed)  │                       │
│ │■ STOP BETTING│ │                                      │                       │
│ └──────────────┘ │                                      │                       │
└──────────────────┴──────────────────────────────────────┴───────────────────────┘
```

### 7.2 Picks inbox with a recommendation card

**Phone (375 px), card collapsed**

```text
┌───────────────────────────────────┐
│ Picks (3 waiting)  (DEMO) (PAPER) │
│ (Waiting ✕) (Confidence 70+ ✕)    │
│ [⚲ Filters]                       │
├───────────────────────────────────┤
│ DEMO LEAGUE · Today 20:45 (in 45m)│
│ Northbridge FC vs Eastvale Town   │
│                                   │
│ K. Varga                          │
│ Usually: Centre-back (CB)         │
│ Today: Striker (ST) (✓ Confirmed) │
│ "Defender starts up front"        │
│                                   │
│ THE BET                           │
│ Over 0.5 shots on target          │
│ Price 5.00 at DemoBook Alpha    ⓘ │
├─────────────────┬─────────────────┤
│ OUR ESTIMATE  ⓘ │ PRICE SUGGESTS ⓘ│
│ 28% chance      │ 20% chance      │
├─────────────────┼─────────────────┤
│ VALUE ⓘ         │ EVIDENCE SCORE ⓘ│
│ +40% (estimate) │ 91 / 100        │
├─────────────────┴─────────────────┤
│ Suggested bet EUR 10.00           │
│ You could get back EUR 50.00 (est)│
│ ✓ Took 3 shots in last 2 cup games│
│ ⚠ Could be moved back at half time│
│ Price checked 2 min ago           │
│ Expires in 12 min                 │
│ ▸ Show evidence and details       │
├───────────────────────────────────┤
│ [ ✕  DON'T BET ] [ ✓  ACCEPT BET ]│
├───────────────────────────────────┤
│  Home  ◉Picks   Bets  Live  More  │
└───────────────────────────────────┘
```

**Phone, card expanded (scrolls; decision bar stays pinned above navbar)**

```text
┌───────────────────────────────────┐
│ ▾ Why we think this               │
│  (Fact) Official lineup lists     │
│   Varga at ST · Demo feed · 19:45 │
│  (Our reading) Plays as target    │
│   man in a 4-4-2 · model · 19:47  │
│  (Statistic) 3 shots in 2 cup     │
│   games as ST · Demo stats        │
│ ▾ Risks and what would cancel it  │
│  ⚠ Only 2 games in this role      │
│  ⚠ Could be moved back at HT      │
│  ⚠ Pick cancels if he is benched  │
│ ▾ Prices elsewhere                │
│  DemoBook Beta   4.60  3 min ago  │
│  DemoBook Gamma  4.80  5 min ago  │
│  Market without margin: n/a  ⓘ    │
│ ▾ Evidence score breakdown        │
│  Lineup confirmed      95  w 0.15 │
│  Role certainty        80  w 0.15 │
│  Data freshness        98  w 0.10 │
│  ... 7 more factors               │
│ ▾ Model and sources               │
│  Model demo-0.1 · Strategy        │
│  defender-to-attacker v1.0.0      │
│  Settlement: shots on target as   │
│  defined by DemoBook Alpha rules  │
├───────────────────────────────────┤
│ [ ✕  DON'T BET ] [ ✓  ACCEPT BET ]│
├───────────────────────────────────┤
│  Home  ◉Picks   Bets  Live  More  │
└───────────────────────────────────┘
```

**Tablet (1024 px): list plus detail**

```text
┌────┬──────────────────────┬───────────────────────────────────────┐
│ ⌂  │ PICKS (3)  [Filters] │ Northbridge FC vs Eastvale Town 20:45 │
│ ★  │ ┌──────────────────┐ │ K. Varga · CB → ST (✓ Confirmed)      │
│ ▶  │ │▌K. Varga  91/100 │ │ Over 0.5 shots on target · Price 5.00 │
│ ◎  │ │ Over 0.5 SOT 5.00│ │ Our estimate 28% · Price suggests 20% │
│ ≡  │ └──────────────────┘ │ Value +40% (estimate) · Score 91/100  │
│ ▲  │ ┌──────────────────┐ │ ▸ Why we think this                   │
│ ⚙  │ │ P. Mott   74/100 │ │ ▸ Risks and what would cancel it      │
│ ♥  │ │ Over 1.5 shots   │ │ ▸ Prices elsewhere                    │
│ ■  │ └──────────────────┘ │ ┌─────────────────┬─────────────────┐ │
│    │                      │ │ ✕  DON'T BET    │ ✓  ACCEPT BET   │ │
│    │                      │ └─────────────────┴─────────────────┘ │
└────┴──────────────────────┴───────────────────────────────────────┘
```

**Desktop (1440 px): filters, list, detail**

```text
┌──────────────┬────────────────┬──────────────────────────┬──────────────────────────┐
│ ⌂ Overview   │ FILTERS        │ PICKS (3 waiting)        │ PICK DETAIL       (DEMO) │
│ ★ Picks  3   │ Status         │ ┌──────────────────────┐ │ DEMO LEAGUE · 20:45      │
│ ▶ Live       │  ◉ Waiting     │ │▌K. Varga     91/100  │ │ Northbridge FC (home) vs │
│ ◎ Accounts   │ Competition    │ │ CB → ST  Price 5.00  │ │ Eastvale Town            │
│ ≡ Bets       │  ☑ Demo League │ │ Value +40%  in 45 min│ │ K. Varga: CB → ST        │
│ ▲ Performance│ Bookmaker      │ └──────────────────────┘ │ (✓ Confirmed)            │
│ ⚙ Settings   │  ☑ DemoBook A  │ ┌──────────────────────┐ │ Over 0.5 shots on target │
│ ♥ Health     │ Strategy       │ │ P. Mott      74/100  │ │ Price 5.00 DemoBook Alpha│
│              │  ☑ Def to att  │ │ LB → LW  Price 3.10  │ │ Estimate 28% · Price 20% │
│ ■ STOP       │ Market         │ └──────────────────────┘ │ Value +40% · Score 91    │
│              │ Min confidence │                          │ Bet EUR 10.00 → EUR 50.00│
│              │  [ 70 ]        │                          │ ▸ Evidence ▸ Risks       │
│              │ [Clear all]    │                          │ [ ✕ DON'T BET ][✓ ACCEPT]│
└──────────────┴────────────────┴──────────────────────────┴──────────────────────────┘
```

### 7.3 Settings

**Desktop (1440 px): tree plus panel**

```text
┌──────────────┬──────────────────────────────┬─────────────────────────────────────┐
│ ⌂ Overview   │ SETTINGS     [⚲ Search...  ] │ Settings > Money & Safety > Limits  │
│ ★ Picks      │                              │ > Per bet                           │
│ ▶ Live       │ ▾ 1 Money & Safety           │                                     │
│ ◎ Accounts   │    ▸ Mode                    │ BIGGEST SINGLE BET                ⓘ │
│ ≡ Bets       │    ▸ Stake size              │ EUR [ 10.00 ]  [−] [+]              │
│ ▲ Performance│    ▾ Limits                  │                                     │
│ ⚙ Settings   │       ◉ Per bet              │ ┌─────────────────────────────────┐ │
│ ♥ Health     │       ○ Totals               │ │ 🍎 With this, the biggest single│ │
│              │    ▸ Emergency               │ │ bet is EUR 10.00.               │ │
│ ■ STOP       │ ▸ 2 Picks & Strategy         │ └─────────────────────────────────┘ │
│              │ ▸ 3 Accounts & Alerts        │                                     │
│              │ ▸ 4 Look & Feel              │ [Reset this branch to safe values]  │
└──────────────┴──────────────────────────────┴─────────────────────────────────────┘
```

**Phone (375 px): drill-down, one level per screen**

```text
Screen 1                      Screen 2                      Screen 3 (leaf)
┌───────────────────────┐    ┌───────────────────────┐    ┌───────────────────────┐
│ Settings              │    │ < Settings            │    │ < Limits              │
│ [⚲ Search settings  ] │    │ Money & Safety        │    │ Per bet               │
│ ┌───────────────────┐ │    │ ┌───────────────────┐ │    │                       │
│ │ 1 Money & Safety >│ │    │ │ Mode           > │ │    │ BIGGEST SINGLE BET  ⓘ │
│ │ Limits, stop, mode│ │    │ │ Stake size     > │ │    │ EUR [ 10.00 ] [−] [+] │
│ └───────────────────┘ │    │ │ Limits         > │ │    │ ┌───────────────────┐ │
│ ┌───────────────────┐ │    │ │ Emergency      > │ │    │ │🍎 The biggest     │ │
│ │ 2 Picks & Strategy│ │    │ └───────────────────┘ │    │ │ single bet is     │ │
│ └───────────────────┘ │    │                       │    │ │ EUR 10.00.        │ │
│ ┌───────────────────┐ │    │                       │    │ └───────────────────┘ │
│ │ 3 Accounts&Alerts │ │    │                       │    │ [Reset to safe values]│
│ └───────────────────┘ │    │                       │    │                       │
│ ┌───────────────────┐ │    │                       │    │ Saved. [Undo]  (10 s) │
│ │ 4 Look & Feel     │ │    │                       │    │                       │
│ └───────────────────┘ │    │                       │    │                       │
├───────────────────────┤    ├───────────────────────┤    ├───────────────────────┤
│ Home Picks Bets Live ◉│    │ Home Picks Bets Live ◉│    │ Home Picks Bets Live ◉│
└───────────────────────┘    └───────────────────────┘    └───────────────────────┘
```

Tablet: same tree plus panel as desktop, with the rail instead of the sidebar and the tree collapsible into a drawer below 1024 px.

### 7.4 Bet history

**Desktop (1440 px): table**

```text
┌──────────────┬──────────────────────────────────────────────────────────────────────┐
│ ⌂ Overview   │ BET HISTORY   (All)(Open)(Checking)(Settled)(Failed)   Mode: [Paper▾] │
│ ★ Picks      ├────────────┬──────────────┬─────────────┬──────┬───────┬──────┬──────┤
│ ▶ Live       │ When       │ Player / bet │ Status      │ Price│ Stake │Result│ Ref  │
│ ◎ Accounts   ├────────────┼──────────────┼─────────────┼──────┼───────┼──────┼──────┤
│ ≡ Bets       │ Today 19:51│ K. Varga     │(✓ Placed)   │ 5.00 │ 10.00 │ Open │ P-81 │
│ ▲ Performance│ (Pretend)  │ Over 0.5 SOT │             │      │       │      │  ⧉   │
│ ⚙ Settings   ├────────────┼──────────────┼─────────────┼──────┼───────┼──────┼──────┤
│ ♥ Health     │ Yesterday  │ P. Mott      │(✓ Settled)  │ 3.10 │ 10.00 │ Won  │ P-77 │
│              │ (Pretend)  │ Over 1.5 shot│             │      │       │+21.00│  ⧉   │
│ ■ STOP       ├────────────┼──────────────┼─────────────┼──────┼───────┼──────┼──────┤
│              │ 2 days ago │ R. Hale      │(✕ Refused)  │  n/a │ 10.00 │  n/a │  n/a │
└──────────────┴────────────┴──────────────┴─────────────┴──────┴───────┴──────┴──────┘
```

**Phone (375 px): cards**

```text
┌───────────────────────────────────┐
│ Bets          (DEMO) (PAPER)      │
│ (All)(Open)(Checking)(Settled) >  │
├───────────────────────────────────┤
│ K. Varga · Over 0.5 shots on tgt  │
│ (✓ Placed) (Pretend)  Today 19:51 │
│ Price 5.00 · Bet EUR 10.00        │
│ Could get back EUR 50.00          │
│ Ref P-81 ⧉           > Timeline   │
├───────────────────────────────────┤
│ P. Mott · Over 1.5 shots          │
│ (✓ Won) (Pretend)     Yesterday   │
│ Price 3.10 · Bet EUR 10.00        │
│ Got back EUR 31.00 (+21.00)       │
├───────────────────────────────────┤
│  Home   Picks  ◉Bets  Live  More  │
└───────────────────────────────────┘
```

Tablet: the table keeps When, Player, Status, Price and Result; Stake and Reference move into a row expander.

## 8. Interaction states

### 8.1 Loading

```text
┌───────────────────────────────────┐
│ Picks                             │
│ ┌───────────────────────────────┐ │
│ │ ▒▒▒▒▒▒▒▒▒▒▒▒▒▒                │ │   Skeleton cards with the same shape
│ │ ▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒        │ │   as real cards. Screen readers hear
│ │ ▒▒▒▒▒▒▒▒                      │ │   "Loading picks". Reduced motion: no
│ └───────────────────────────────┘ │   shimmer.
└───────────────────────────────────┘
```

### 8.2 Empty

```text
┌───────────────────────────────────┐
│            ☕                      │
│   No picks right now.             │
│   The app is watching 6 matches   │
│   and will tell you when it finds │
│   something worth a look.         │
│   [See matches being watched]     │
└───────────────────────────────────┘
```

### 8.3 Error

```text
┌───────────────────────────────────┐
│ ⚠ We could not load your picks.   │
│ Your connection or our server had │
│ a problem. Nothing was changed.   │
│ [Try again]        ▸ Details      │
└───────────────────────────────────┘
```

### 8.4 Disabled (STOP BETTING is on, or a limit is reached)

```text
┌───────────────────────────────────┐
│ ■ Betting is stopped. [Turn on]   │  ← banner on every page
├───────────────────────────────────┤
│ ...card content...                │
│ [ ✕  DON'T BET ] [ ACCEPT BET ░ ] │
│ You can't accept picks while      │
│ betting is stopped.               │
└───────────────────────────────────┘
```

Limit reached variant: "You reached today's limit of 5 bets. Picks are still shown so you can learn from them."

### 8.5 Confirmation states

**Price moved (re-approval)**

```text
┌───────────────────────────────────┐
│ The price changed                 │
│ It was 5.00 when you clicked.     │
│ It is now 4.60.                   │
│ Our value estimate drops from     │
│ +40% to +29%.                     │
│ Nothing has been placed.          │
│ [ ✕ DON'T BET ] [ ✓ ACCEPT 4.60 ] │
└───────────────────────────────────┘
```

**Result: paper bet placed**

```text
┌───────────────────────────────────┐
│ ✓ PAPER BET PLACED                │
│ Over 0.5 shots on target          │
│ K. Varga · Price 5.00             │
│ Pretend bet EUR 10.00             │
│ [See in Bets]                     │
└───────────────────────────────────┘
```

**Unsure (SUBMISSION_UNKNOWN)**

```text
┌───────────────────────────────────┐
│ ? We are not sure the bet went    │
│   through. We are checking with   │
│   the bookmaker now.              │
│   Do not place it again anywhere. │
│   [See status]                    │
└───────────────────────────────────┘
```

**LIVE confirmation sheet (Stage 7, locked today)**

```text
┌───────────────────────────────────┐
│ REAL MONEY                        │
│ Place this bet at DemoBook Alpha? │
│ K. Varga · Over 0.5 shots on tgt  │
│ Northbridge FC vs Eastvale Town   │
│ Price at least 4.85 · Stake 10.00 │
│ [Cancel]  [Place real bet EUR 10] │
└───────────────────────────────────┘
```

**Turning STOP BETTING off**

```text
┌───────────────────────────────────┐
│ Turn betting back on?             │
│ New bets can be placed again when │
│ you press ACCEPT BET.             │
│ [Keep stopped]   [Turn betting on]│
└───────────────────────────────────┘
```

## 9. Motion

Motion is purposeful and short (under 250 ms): card expand, sheet slide, result toast. `appearance.motion = REDUCED` or the OS reduced-motion setting replaces movement with fades. No decorative animation near the decision buttons.
