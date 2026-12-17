# Providers and ingestion

Status: built and tested without any network access. Nothing here has been run against a real provider yet, because no API keys exist. Everything marked "docs" below was read from the official documentation on 2026-11-30. Everything marked "unverified" must be confirmed with the live contract tests (see "Trying it live").

Packages: `backend/src/betai/providers` (clients) and `backend/src/betai/ingestion` (service, Lambda handler, CLI). Provider choices come from section 5 of [PROVIDER_CAPABILITY_MATRIX.md](PROVIDER_CAPABILITY_MATRIX.md).

## What exists

| Module | Role |
|---|---|
| `providers/base.py` | `FootballDataProvider` and `OddsProvider` interfaces |
| `providers/models.py` | Normalised pydantic models (reusing `betai.core.schemas` literals), `ProviderCapabilities`, `FetchResult` (valid items plus items that failed validation) |
| `providers/http.py` | httpx client: timeouts, retries with jitter on transient errors only, sliding window rate limiter, circuit breaker, secret redaction, injectable transport |
| `providers/sportmonks.py` | Sportmonks Football API v3 client |
| `providers/the_odds_api.py` | The Odds API v4 client |
| `providers/mapping.py` | Identifier mapping (`provider_identifier_mappings`), name normalisation, fixture and player matching |
| `ingestion/service.py` | One ingestion cycle: fetch, validate, de-duplicate, map, persist, provenance, feed health |
| `ingestion/freshness.py` | Freshness thresholds and STALE checks (pure, takes `now`) |
| `ingestion/archive.py` | `RawArchive` interface with in memory, local file and S3 (lazy boto3) implementations |
| `ingestion/handler.py` | Lambda handler `betai.ingestion.handler.handler` |
| `ingestion/__main__.py` | CLI `python -m betai.ingestion run --once` |

## Sportmonks client

Docs read: [authentication](https://docs.sportmonks.com/v3/welcome/authentication), [rate limit](https://docs.sportmonks.com/v3/api/rate-limit), [pagination](https://docs.sportmonks.com/v3/tutorials-and-guides/tutorials/introduction/pagination), [lineups and formations](https://docs.sportmonks.com/v3/tutorials-and-guides/tutorials/lineups-and-formations), [fixtures](https://docs.sportmonks.com/v3/endpoints-and-entities/endpoints/fixtures), [player statistic types](https://docs.sportmonks.com/v3/definitions/types/statistics/player-statistics).

| Capability | Implemented as | Verified |
|---|---|---|
| Auth | `Authorization: <token>` header, no `Bearer`. The token never appears in a URL | docs |
| Fixtures | `GET /fixtures/between/{start}/{end}` (max 100 days), `include=participants` | docs |
| Pagination | Cursor: `per_page` (1 to 50) on the first call, then `cursor=next_cursor`, never both. Legacy `next_page` honoured if present | docs |
| Lineups, formations, positions | `GET /fixtures/{id}?include=participants;formations;lineups.detailedposition;lineups.details`. Type 11 starting XI, type 12 bench. `formation_field`, `formation_position`, detailed position with coarse group fallback (flagged INFERRED) | docs |
| Player statistics | From `lineups.details`: shots 42, shots on target 86, goals 52, assists 79, minutes 119, passes 80, accurate passes 116, tackles 78, rating 118. A missing statistic is `None`, never zero | docs (type ids) |
| Injuries and suspensions | `GET /teams/{id}?include=sidelined` (no standalone endpoint exists) | docs |
| Historical statistics | Fixtures between dates with `lineups.details`, finished fixtures only. Depth depends on the plan | docs |
| Rate limit | Per entity per hour: Free 3,000, Starter 2,000, Growth 2,500, Pro 3,000, Enterprise 5,000. The limiter defaults to 2,000 per hour | docs |

Unverified (flagged, handled defensively, never guessed):

1. `participants[].meta.location` ("home" or "away"). It is not on the pages read. A fixture without it is dead-lettered. If the live test shows every fixture rejected for this reason, the home and away rule needs a different source (for example the `formations` include, which documents a `location`).
2. Meaning of numeric `state_id` values. Only 5, 7 and 8 are documented as finished states. For other states the status is inferred from kickoff time (SCHEDULED before kickoff, LIVE for 3 hours after, otherwise SCHEDULED). Postponed and cancelled fixtures are therefore not detected yet.
3. The 429 body and a `Retry-After` header. The client honours `Retry-After` only if the server sends it.
4. Whether goals (type 52) is a plain number in `lineups.details` (the docs say it can be split by open play and penalties). A non numeric value becomes `None` and the row is then skipped, not zero filled.
5. Expected lineups are not used. This client only produces CONFIRMED lineups.
6. The competition name is not fetched, so competitions are stored as "sportmonks league <id> (name not fetched)".

## The Odds API client

Docs read: [v4 guide](https://the-odds-api.com/liveapi/guides/v4/), [betting markets](https://the-odds-api.com/sports-odds-data/betting-markets.html), [bookmakers](https://the-odds-api.com/sports-odds-data/bookmaker-apis.html), [rate limit](https://the-odds-api.com/guide/rate-limit.html), [error codes](https://the-odds-api.com/liveapi/guides/v4/api-error-codes.html).

| Capability | Implemented as | Verified |
|---|---|---|
| Auth | `x-api-key` header (the `apiKey` query parameter also exists, not used) | docs |
| Events | `GET /v4/sports/{sport}/events` with `commenceTimeFrom` and `commenceTimeTo`. Free | docs |
| Player props | `GET /v4/sports/{sport}/events/{eventId}/odds` with `regions`, `markets`, `oddsFormat=decimal`, `dateFormat=iso`. One event per call | docs |
| Outcome shape (over/under) | `name` Over or Under, `description` player, `point` line, `price` | docs |
| Credits | event odds cost is unique markets returned times regions (10 bookmakers count as one region). `/sports` and `/events` are free. Headers `x-requests-remaining`, `x-requests-used`, `x-requests-last` are read after every call. A `min_credits_reserve` stops calls that would drop below the reserve | docs |
| Rate limit | 30 requests per second on paid plans, HTTP 429. The limiter defaults to 5 per second | docs |
| Per bookmaker timestamps | Market level `last_update`, falling back to bookmaker level | docs |

Soccer player prop market keys that exist in the docs: `player_goal_scorer_anytime`, `player_first_goal_scorer`, `player_last_goal_scorer`, `player_assists`, `player_assists_alternate`, `player_shots`, `player_shots_alternate`, `player_shots_on_target`, `player_shots_on_target_alternate`, `player_to_receive_card`, `player_to_receive_red_card`.

Covered by this client (mapped to internal market types): anytime goalscorer, shots, shots on target, assists. Everything else is ignored on purpose, including the alternate lines, because nothing documents that their settlement rules equal the main markets.

Bookmakers and markets actually covered: the docs say soccer player props come from US bookmakers only, for EPL, Ligue 1, Bundesliga, Serie A, La Liga and MLS. They do not list which bookmaker keys carry them, so the client records the `bookmaker_key` of every quote and does not assume a list. The US region keys in the docs are `betonlineag, betmgm, betrivers, betus, bovada, williamhill_us, draftkings, fanatics, fanduel, lowvig, mybookieag` (us) and `ballybet, betanysports, betparx, betwhale, courtside, espnbet, fliff, hardrockbet and variants, rebet` (us2). Which of them quote soccer props is only known after a live call.

Unverified:

1. The soccer sport keys. The docs show `soccer_epl` inside a cost example and `soccer_usa_mls` in the `/sports` example only. Sport keys are therefore configuration (`ODDS_API_SPORT_KEYS`). Call `GET /v4/sports` (free) to list them.
2. The outcome shape of `player_goal_scorer_anytime`. The client accepts name Yes or No with the player in `description`, or the player name in `name` with no description (read as Yes). Anything else is dead-lettered.
3. Settlement rules (90 minutes, starter required). `settlement_rules` stays `None` on every quote: nothing may treat prices from two bookmakers as the same bet until the rules are documented.
4. HTTP statuses and bodies for 401 and 422. The client treats 401 and 403 as authentication problems and never retries them.
5. Whether `us_dfs` and `us_ex` are valid `regions`. Only `us` is used by default.
6. Market status. The API has no explicit status. A suspended market stops advancing `last_update` and drops out after about 15 minutes, so quotes are always stored as OPEN and the freshness check (below) is what protects you.

## Differences from the capability matrix

The matrix was not edited. The docs differ from it in these places:

1. The Odds API per second limit: the matrix says UNVERIFIED, the docs state 30 requests per second on paid plans.
2. Sportmonks pagination is cursor based (`next_cursor`), not `next_page`.
3. Sportmonks has no standalone injuries endpoint. Sidelined data is an include on teams and fixtures.
4. Sportmonks free plan limit is 3,000 calls per entity per hour (the matrix lists the four paid figures only).
5. The matrix says Odds API soccer player props are "fetched one event at a time" and that holds, and the cost formula for that call is unique markets returned times regions (not markets requested).

## How ingestion works

One cycle (`IngestionService.run_cycle`):

1. Fixtures for today and the next 3 days (`INGEST_LOOKAHEAD_DAYS`).
2. Lineups and player statistics for fixtures that kick off within 3 hours or finished within 12 hours.
3. For each configured sport key: events within the next 24 hours (free), matched to our fixtures by normalised team names and kickoff within 30 minutes (ambiguous or missing means skipped and counted), then player props for each matched event.
4. Freshness evaluation of every feed.

Rules enforced:

* Odds go to the immutable `odds_snapshots` table (data source LIVE). The provider timestamp, capture timestamp, latency in milliseconds and the stale flag are stored in `ingestion_provenance`, keyed to the snapshot id. Players in odds are resolved by normalised name against the two teams of the fixture, and only an unambiguous match is used.
* Idempotency: every observation has a unique `content_key` (hash of provider, event, bookmaker, market, player, line, selection, price and provider timestamp). Re-ingesting the same payload writes nothing. A changed price, or a provider re-stamp of the same price, is a new observation and a new snapshot. Lineups and fixtures are hashed the same way.
* Payloads that fail validation are archived raw through `RawArchive` and recorded in `ingestion_dead_letters`. The same payload is recorded once.
* A statistic that is missing is skipped, never stored as zero. Player rows without a position are not stored in lineups (the database requires one and none is invented).
* One failing feed never stops the others. Errors are recorded in the feed health table with secrets redacted, and returned in the cycle summary.
* Redacted values read `[REDACTED]` everywhere (logs, error text and request URLs), from the one module `betai.logs`. Until December 2026 provider URLs and errors used `***REDACTED***`. `redact_url` now leaves `[` and `]` unencoded in the query, so the marker reads the same in a URL (other query values that contain brackets are no longer percent-encoded either). Anything that matched the old marker in stored errors or old log lines must look for both.
* Mapped internal ids are created once per provider id. A fixture already known from another provider (same teams and kickoff) is linked, not duplicated.

### Freshness

Thresholds (`ingestion/freshness.py`). From the brief (`docs/OPERATIONS.md` alert thresholds and `docs/STRATEGY_SKILLS.md`): odds 5 minutes within 3 hours of kickoff, lineups 15 minutes within 1 hour of kickoff, player statistics 7 days. Outside those windows the defaults are this package's own choice and can be changed in `FreshnessPolicy`: odds 60 minutes, lineups 6 hours, fixtures and injuries 24 hours.

Two levels:

* Per observation: an odds snapshot whose provider timestamp (or capture time) is older than the threshold is flagged `is_stale` in provenance and counted in `snapshots_stale`.
* Per feed: `ingestion_feed_health.freshness_status` is FRESH, STALE or NEVER, with `age_seconds` and `stale_after_seconds`. A feed that never succeeded is NEVER, not FRESH. Consumers must treat STALE and NEVER as "abstain or downgrade", never as usable data.

## Tables owned by ingestion

`ingestion_provenance`, `ingestion_feed_health` and `ingestion_dead_letters` are models in `betai.db.models` (`Provenance`, `FeedHealth`, `DeadLetter`) and Alembic revision 0011 creates them, so `migrate` (local start-up, or the API Lambda's `migrate` action on AWS) must run before ingestion. The ingestion Lambda never creates tables. They have no foreign keys into other tables: a provenance row outlives what it points at.

## Getting free tokens

| Provider | Free tier | Variable |
|---|---|---|
| Sportmonks | Free plan, 2 leagues (Danish Superliga and Scottish Premiership per the matrix), personal token from the Sportmonks dashboard (MySportmonks, API tokens). Read their terms before any commercial use (matrix section 4.7) | `SPORTMONKS_API_TOKEN` |
| The Odds API | Free plan, 500 credits, key sent by email after signing up at the-odds-api.com. Soccer props need player prop markets, which cost credits per call | `ODDS_API_KEY` |

Set them for one PowerShell session (never commit them, never put them in a `VITE_` variable):

```powershell
$env:SPORTMONKS_API_TOKEN = "paste-token-here"
$env:ODDS_API_KEY = "paste-key-here"
$env:ODDS_API_SPORT_KEYS = "soccer_epl"
```

Both clients refuse to start without their secret and the handler skips a provider whose secret is missing, saying so in the summary. In AWS, store them in one Secrets Manager secret as JSON (`{"SPORTMONKS_API_TOKEN": "...", "ODDS_API_KEY": "..."}`) and set `SECRETS_ARN`.

## Trying it live

1. Set the tokens as above.
2. Run the contract tests. They call the real APIs and are skipped when the variable is unset:
   ```powershell
   cd backend
   .venv\Scripts\python -m pytest -m live -s
   ```
3. Run one cycle locally against the embedded PostgreSQL:
   ```powershell
   $env:STAGE = "local"
   .venv\Scripts\python -m betai.ingestion run --once --archive-dir .\raw-archive
   ```
   The output is a JSON summary with counts, errors and skipped providers. Tokens are never printed.
4. Check the live test output for the unverified items listed above (INVALID lines about `meta.location`, the soccer sport keys from `/v4/sports`).

## Configuration reference

| Variable | Default | Meaning |
|---|---|---|
| `SPORTMONKS_API_TOKEN`, `ODDS_API_KEY` | none | Secrets, read through the secret provider |
| `SECRETS_ARN` | none | Secrets Manager secret holding the JSON above |
| `ODDS_API_SPORT_KEYS` | none | Comma separated sport keys, required for odds |
| `ODDS_API_REGIONS` | `us` | Regions for the props call |
| `ODDS_API_MARKETS` | the four mapped markets | Markets requested per event |
| `ODDS_API_CREDIT_RESERVE` | 50 | Calls are refused locally below this many credits |
| `INGEST_LOOKAHEAD_DAYS`, `INGEST_ODDS_WINDOW_HOURS` | 3, 24 | Fixture and odds windows |
| `RAW_ARCHIVE_BUCKET`, `RAW_ARCHIVE_PREFIX`, `RAW_ARCHIVE_DIR` | none (memory only) | Where raw dead letter payloads are kept |
| `DATABASE_URL` or `DB_HOST DB_NAME DB_USER DB_REGION` or `STAGE=local` | none | Database, see `betai.db.session` |

## Cost notes

* Each Odds API props call costs (markets returned) times (regions). Four markets in one region is up to 4 credits per event per cycle, so the free 500 credits last about 125 event polls. Poll less often than every 5 minutes on the free plan, or only for fixtures that matter.
* Sportmonks counts each page of a paginated response as one call against the entity bucket. A cycle uses 1 call per 50 fixtures plus 1 call per fixture in the lineup window.
* Provider licence terms (matrix section 4.7 and 4.12) apply to anything beyond personal paper mode use.

## Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| `providers_skipped` lists a provider | The secret variable is not set in the process running the handler or CLI |
| Every Sportmonks fixture is dead-lettered with "meta.location" | The undocumented field is absent. Inspect one payload in the dead letter archive and change the home and away rule |
| `ProviderAuthError` (401 or 403) | Wrong token, or the plan does not cover the league or include. Not retried on purpose |
| `ProviderRateLimited` after retries | Reduce polling. For Sportmonks the limit is per entity per hour, for The Odds API 30 per second on paid plans |
| `CircuitOpenError` | Five consecutive failures opened the breaker for 60 seconds. Check the provider status, the next cycle retries |
| `CreditBudgetExceeded` | Remaining Odds API credits are below `ODDS_API_CREDIT_RESERVE` |
| Odds events counted in `events_unmatched` | The event team names or kickoff do not match any known fixture (different spelling, or a league you do not ingest fixtures for). Add the league on the fixtures side first |
| `quotes_unmatched_player` is high | Players are only known after their team lineup was ingested. Lineups appear about 1 hour before kickoff |
| Feed shows STALE | The last successful cycle is older than the threshold. Check the schedule and the `last_error` column |
