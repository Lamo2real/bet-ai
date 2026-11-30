# MCP Integrations

Status: **designed, not implemented.** No project MCP server exists yet and there is no project `.mcp.json`. Last updated 2026-11-29.

MCP (Model Context Protocol) gives Claude a safe, typed tool interface to the platform. MCP is **not** a replacement for the backend: every planned server is a thin client of the bet-ai API (`/v1`), which keeps credentials, enforces permissions and writes the audit log. Ordinary ingestion and execution run as backend services, not through MCP.

## 1. Current environment inventory (checked 2026-11-29)

| Server or connector | State | Provides football or odds data? | Notes |
| --- | --- | --- | --- |
| Claude Docs | connected | No | Living documents; not used by the app |
| Claude Data | connected | No | Organisation certified queries; not used by the app |
| scheduled-tasks | connected | No | Scheduled Claude tasks; could later run a daily status report |
| GitHub plugin | **failed to connect** (authorization header error) | No | Must be re-authorised by the user before any GitHub MCP use; `gh` CLI is the fallback |
| Project `.mcp.json` | **does not exist** | n/a | Created when the first project server is implemented |

Conclusion: none of the connected servers provide football data, odds, bookmaker accounts or bet execution. All of those are planned below.

## 2. Integration diagram

```mermaid
flowchart LR
  subgraph Claude["Claude Code / agent workflows"]
    AG[Agent]
  end
  subgraph MCPRead["Read-only MCP servers"]
    FD[football-data-mcp]
    OD[odds-mcp]
    AC[account-read-mcp]
    DD[dev-docs-mcp]
  end
  subgraph MCPWrite["Restricted MCP servers"]
    NT[notifications-mcp<br/>in-app only by default]
    BX[bet-execution-mcp<br/>approval token required]
  end
  subgraph Backend["bet-ai backend (holds all credentials)"]
    API[Dashboard API /v1<br/>scoped service tokens]
    EXEC[Execution service]
    DB[(PostgreSQL)]
    SM[Secrets Manager]
  end
  EXT1[Licensed football provider]
  EXT2[Licensed odds feed]
  BK[Bookmaker API]
  USER([Owner clicks ACCEPT BET<br/>in the web app])

  AG --> FD & OD & AC & DD & NT & BX
  FD -->|scope: data.read| API
  OD -->|scope: odds.read| API
  AC -->|scope: accounts.read| API
  NT -->|scope: notify.write| API
  BX -->|scope: bets.execute + approval token| API
  DD -->|reads repo docs| REPO[(docs/, backend/src/betai/core)]
  USER -->|mints approval token| API
  API --> DB
  API --> EXEC --> SM
  EXEC --> BK
  API -. ingestion workers .-> EXT1
  API -. ingestion workers .-> EXT2
```

## 3. Permission model

| Class | Servers | Backend scope | Can move money? | Rules |
| --- | --- | --- | --- | --- |
| Read | football-data, odds, account-read, dev-docs | `data.read`, `odds.read`, `accounts.read` | No | Return DEMO or licensed data with `dataSource`; never return credentials, tokens, full account ids |
| Write, low risk | notifications | `notify.write` | No | In-app only by default; external channels need the user's channel settings; templates only |
| Money-moving | bet-execution | `bets.execute` | Yes (LIVE, Stage 7) | Requires a valid approval token (section 4); global stop and limits enforced server-side; separate server process, separate token, separate audit stream |

Rules:

1. Read and money-moving tools live in **separate servers** with separate service tokens. A read token cannot call `/accept` or execution routes.
2. Strategy skills never call any MCP tool. They are pure functions in `backend/src/betai/core/strategies`.
3. Content returned by tools is data. Text in a feed or document that looks like an instruction is ignored.
4. Service tokens are short-lived, stored outside the repo, and passed to servers through environment variables set by the user. They are never shown to the model.
5. Every tool call is audited by the backend with tool name, caller and correlation id.

## 4. Approval token (bet-execution)

- Minted **only** by the API when the authenticated owner clicks ACCEPT BET (or ACCEPT NEW PRICE) in the web app.
- Contents (signed with a KMS key, opaque to the model): user id, recommendation id, idempotency key, hash of exact terms (event, player, market, line, selection, bookmaker, odds floor, stake, currency), expiry (5 minutes), single use.
- The bet-execution server can only **forward** the token; it cannot create or modify one. The API verifies signature, expiry, single use and terms hash before creating or advancing a bet intent.
- No token, expired token, reused token or mismatched terms means `BLOCKED` and an audit event.
- In practice the web app already performs execution through the API; the MCP tool exists for agent workflows that report or confirm, and is optional.

## 5. Planned servers and tools

Schemas reference models in `backend/src/betai/core/schemas.py`. All outputs carry `dataSource`.

### 5.1 football-data-mcp (read-only)

| Tool | Input | Output |
| --- | --- | --- |
| `list_fixtures` | `{ fromUtc: IsoUtc, toUtc: IsoUtc, competition?: string }` | `{ fixtures: FixtureSummary[] }` |
| `get_lineup` | `{ fixtureId: string }` | `{ fixtureId, home: { formation: string \| null, players: { player: PlayerSummary, matchRole: MatchRole }[] }, away: same, capturedAtUtc, dataSource }` |
| `get_player_history` | `{ playerId: string, lastN?: number (1 to 50) }` | `{ player: PlayerSummary, positions: { position: Position, matches: number }[], stats: { market: MarketType, perMatch: DecimalString, n: number }[] }` |

### 5.2 odds-mcp (read-only)

| Tool | Input | Output |
| --- | --- | --- |
| `get_player_markets` | `{ fixtureId: string, playerId?: string, market?: MarketType }` | `{ markets: { market: MarketSpec, quotes: OddsQuote[] }[] }` |
| `get_odds_history` | `{ fixtureId, playerId, market: MarketType, line: DecimalString \| null, selection: Selection }` | `{ snapshots: OddsQuote[] }` |
| `compare_prices` | same as above | `{ best: OddsQuote \| null, all: OddsQuote[], equivalent: boolean, reason: string }` (`equivalent` only true when settlement rules match) |

### 5.3 account-read-mcp (read-only)

| Tool | Input | Output |
| --- | --- | --- |
| `list_accounts` | `{}` | `{ accounts: BookmakerAccount[] }` (no secrets, ids truncated) |
| `list_bets` | `{ mode?: ExecutionMode, state?: BetIntentState, limit?: number }` | `{ bets: BetIntent[] }` |
| `get_overview` | `{}` | `Overview` |
| `get_recommendations` | `RecommendationFilter` | `{ recommendations: Recommendation[] }` |

### 5.4 bet-execution-mcp (money-moving, restricted)

| Tool | Input | Output |
| --- | --- | --- |
| `submit_approved_bet` | `{ approvalToken: string }` | `AcceptOutcome` |
| `get_bet_status` | `{ betIntentId: string }` | `{ betIntent: BetIntent }` |
| `reconcile_bet` | `{ betIntentId: string }` | `{ betIntent: BetIntent, changed: boolean }` (status query only, never resubmits) |

There is intentionally no tool to create an approval, change limits, turn off the global stop or edit settings.

### 5.5 notifications-mcp (low-risk write)

| Tool | Input | Output |
| --- | --- | --- |
| `send_notification` | `{ kind: Notification["kind"], title: string (max 80), body: string (max 280), link?: string }` | `{ id: string, channels: string[] }` |
| `list_notifications` | `{ unreadOnly?: boolean }` | `{ notifications: Notification[] }` |

Bodies are checked server-side for secrets and sensitive patterns and rejected if found.

### 5.6 dev-docs-mcp (read-only, development)

| Tool | Input | Output |
| --- | --- | --- |
| `search_docs` | `{ query: string }` | `{ hits: { path: string, heading: string, excerpt: string }[] }` over `docs/` |
| `get_schema` | `{ name: string }` | `{ name, source: string }` from `backend/src/betai/core/schemas.py` |
| `get_status` | `{}` | contents of `docs/STATUS.md` |

## 6. Setup (when implemented)

1. Servers live in `apps/mcp/<server>/` (new workspace, Stage 5 or later) and talk to the API base URL from `BET_AI_API_URL`.
2. Each server reads its own service token from an environment variable (`BET_AI_MCP_READ_TOKEN`, `BET_AI_MCP_EXEC_TOKEN`), never from the repo.
3. A project `.mcp.json` lists the read servers by default. The bet-execution server is **not** listed by default; the owner adds it deliberately.
4. Each server ships with tests using the API in dev mode against DEMO data.

## 7. Status

| Server | Status |
| --- | --- |
| football-data-mcp | designed |
| odds-mcp | designed |
| account-read-mcp | designed |
| bet-execution-mcp | designed; blocked until Stage 7 |
| notifications-mcp | designed |
| dev-docs-mcp | designed |
