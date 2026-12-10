# Cloudbet adapter (Stage 7, LOCKED)

Status date: 2026-11-30

**Real-money betting through Cloudbet is NOT enabled.** The adapter exists so the owner can verify it and switch it on later. Today nothing in the running application can place a bet with Cloudbet: LIVE mode is still blocked with `LIVE_DISABLED` in the execution service, the adapter registry hands out Cloudbet for read access only, and the submit code refuses to run unless it is explicitly armed (which only tests do). Nothing here has been run against the real Cloudbet service. No account, key or funds were used.

Code: `backend/src/betai/adapters/cloudbet.py` and `cloudbet_models.py`. Tests: `backend/tests/adapters/test_cloudbet_*.py` and `backend/tests/api/test_cloudbet_api.py`. Research behind it: `docs/PROVIDER_CAPABILITY_MATRIX.md` section 4.1 and section 5.

## 1. Official documentation used

All read on 2026-11-30. Every URL is also cited in the module docstrings.

| Document | URL |
| --- | --- |
| Trading API v4.0.0 (place, status, history) | https://www.cloudbet.com/api/openapi-trading-v2.yaml |
| Account API v1 (currencies, balance) | https://www.cloudbet.com/api/swagger-account.yaml |
| Feed API v2 (odds and markets) | https://www.cloudbet.com/api/swagger.yaml |
| Markets list linked from the Trading spec | https://gist.github.com/kgravenreuth/6703e1e213aecac4d5728f2f699d34e7 |
| API home | https://www.cloudbet.com/api/ |
| Terms | https://www.cloudbet.com/en/help/terms (summarised in the matrix, must be re-read live) |

## 2. What is implemented

| Area | What exists | Where |
| --- | --- | --- |
| Typed HTTP clients | `CloudbetReadClient` (feed, account, status, history) and `CloudbetTradingClient` (adds place straight bet). Built on `httpx`, injectable transport and secret provider, 10 second timeout (5 seconds to connect), no automatic retries, one shared limiter of 2 requests per second | `cloudbet.py` |
| Auth | Header `X-API-Key`. The key comes from an injected provider or the environment variable `CLOUDBET_API_KEY`, is read at call time, and is redacted from logs, errors and reprs | `cloudbet.py` |
| Wire models | Pydantic models with `Decimal` money, odds and probabilities. JSON is parsed with `parse_float=Decimal`. Unknown extra fields are ignored, missing required fields make the answer "unexpected" | `cloudbet_models.py` |
| Read adapter | `CloudbetReadAdapter`: odds (event, line, fixtures), balance, history, status. It has no `submit` | `cloudbet.py` |
| Full adapter | `CloudbetAdapter` implements the `BookmakerAdapter` protocol (`submit`, `get_status`, `capabilities`). It is registered nowhere and `submit` is locked (see section 4) | `cloudbet.py` |
| Market mapping | `map_market(MarketSpec)` returns a mapping only where the docs define a market key, otherwise `Unsupported` | `cloudbet.py` |
| Selection resolver | `FeedSelectionResolver` maps a bet-ai selection (fixture, player, market) to a Cloudbet event id, `marketUrl` and current price from Feed v2 reads only. It returns an explicit unresolved result whenever anything does not match exactly. Not wired into any production path (see section 8) | `cloudbet_resolver.py` |
| Reconciliation | `get_status(reference)` looks the bet up by `referenceId` and maps the answer to ACCEPTED, REJECTED, NOT_FOUND or UNKNOWN | `cloudbet.py` |
| Registry | `AdapterRegistry.for_read(bookmaker, capability)` returns the read adapter for ODDS_FEED, PLAYER_PROPS, BALANCE, BET_HISTORY and STATUS_RECONCILIATION. `BET_PLACEMENT` always returns `None`. `for_mode("LIVE", ...)` still returns `None` | `adapters/__init__.py` |
| Accounts | `GET /v1/accounts` appends an optional read-only "Cloudbet (read only)" row. Without a key it shows `PENDING_CREDENTIALS` and sends no request. With a key it reads one balance (cached 60 seconds) and shows `CONNECTED` or `ERROR`. The API contract is unchanged (`backend/openapi.json` is byte identical) | `services/accounts.py`, `api/routes/read.py` |

### Capability report (honest)

Nothing is `SUPPORTED`, because nothing has been verified live.

| Capability | Without a key | With a key | Note |
| --- | --- | --- | --- |
| ODDS_FEED, BALANCE, BET_HISTORY, STATUS_RECONCILIATION | PENDING_CREDENTIALS | UNVERIFIED | Implemented from the docs |
| PLAYER_PROPS | PENDING_CREDENTIALS | UNVERIFIED | Only anytime goalscorer has a documented market key, and its outcome format is undocumented |
| BET_PLACEMENT (full adapter) | PENDING_CREDENTIALS | UNVERIFIED | Implemented, locked, never run |
| BET_PLACEMENT (read-only registration, shown on the accounts page) | NOT_SUPPORTED | NOT_SUPPORTED | The app cannot place bets through the registered access |

## 3. Behaviour rules and how they follow the documentation

| Rule | Behaviour | Documentation basis |
| --- | --- | --- |
| Rate limit | One sliding window limiter: at most 2 requests per second across every call (place, status, history, and also feed and account) | Trading spec: 2 requests per second for place, status and history. Feed and Account limits are not stated (UNVERIFIED), so the same budget is applied |
| Reference id | `referenceId` is a version 5 UUID derived from the intent's idempotency key, so the same intent always gets the same reference. The execution service looks bets up by that key, which is unique per intent in the database | Trading spec: referenceId is a UUID, a repeated value returns 400 |
| Persist the bet id | An accepted placement returns the provider `betId` as `platform_reference` for the execution service to store. A status query returns it too | Reference ids are guaranteed for one day only, so the bet id is the durable handle |
| No blind retry | A submission is sent at most once per reference id per process (the reference is recorded before the call). A timeout, a transport failure, a 5xx or any unclear answer is `SubmitUnknown`, never a second request. A second `submit` for the same intent returns `SubmitUnknown` without sending | The matrix and the Trading spec: look the bet up by referenceId after a network failure |
| Accepted | HTTP 200, state ACCEPTED, same referenceId, same currency, positive stake, price above 1 | Trading spec response schema |
| Rejected | HTTP 200 with state REJECTED and a documented code (except DUPLICATE_REQUEST, INTERNAL_SERVER_ERROR, NOT_FOUND). HTTP 400 with a documented error status (except DUPLICATE_REQUEST, INTERNAL_SERVER_ERROR). HTTP 401, 403 and 429 (refused before processing). Reoffers are reported in the reason and never taken automatically | Trading spec |
| Duplicate reference | HTTP 400 DUPLICATE_REQUEST is `SubmitUnknown`: the earlier bet may exist, so reconcile by status | Trading spec: submitting the same referenceId twice returns 400 |
| Unknown | PENDING_ACCEPTANCE, COMPLETED, CANCELLED, malformed JSON, a wrong shape, a different referenceId, mismatching currency or stake, unexpected HTTP status | Conservative choice |
| Partial stake and price change | Always `acceptPartialStake = false` and `priceChange = NONE` | Conservative choice; the spec offers NONE, BETTER and SLIPPAGE_TOLERANCE |
| Test currency | The full adapter refuses any currency except `PLAY_EUR` until the code is changed | Trading spec: support enables PLAY_EUR test funds on request |
| Status mapping | ACCEPTED and COMPLETED straight bets with price and stake are ACCEPTED. REJECTED is REJECTED. PENDING_ACCEPTANCE, CANCELLED, cashout, multiples, missing price or stake, more than one match, and every failure are UNKNOWN. An empty answer is UNKNOWN by default (see section 5, item 5) | Trading spec |

## 4. Why submit cannot run today

Four independent locks, each with tests:

1. The execution service blocks LIVE with `LIVE_DISABLED` (unchanged) and also requires the adapter's mode to equal the configured mode and to be PAPER. `CloudbetAdapter.mode` is `LIVE`, so even an adapter wired into the registry by mistake is blocked (`test_even_a_full_armed_cloudbet_adapter_in_the_paper_slot_is_blocked`).
2. The registry never returns `CloudbetAdapter` or `CloudbetTradingClient`. It builds only a `CloudbetReadAdapter` over a `CloudbetReadClient`, which has no place method. Tests check every registry, bookmaker name, mode and capability combination, and scan the source for any other construction.
3. `CloudbetAdapter.submit` returns "locked" without any network call unless built with `submit_armed=True`. Production code never sets it.
4. Settings cannot be switched to LIVE in a way that reaches an adapter: accepting a tip with `money.mode = LIVE` returns `LIVE_DISABLED` and Cloudbet is never called (`test_switching_settings_to_live_is_still_rejected_and_cloudbet_is_never_called`).

## 5. What is verified against the documentation only, and what is NOT verified

Verified only by reading the official specs (no live call has ever been made):

* Paths, methods, header name, request and response field names, state and rejection enums, stake format limits, the 2 requests per second limit for the Trading endpoints, the referenceId behaviour, the id query limits (20) and the history limit range (1 to 50).
* The soccer market keys `soccer.anytime_goalscorer` and `soccer.last_goalscorer` exist in the markets list (updated 2026-09-14).

NOT verified (marked UNVERIFIED in code comments and treated conservatively):

1. **Player outcome key.** `soccer.anytime_goalscorer` has the dynamic outcomes `dynamic.player` and `dynamic.no_goal`. How a specific player is written inside `marketUrl` is not documented. The mapper therefore says the outcome must be copied from the feed's selection `marketUrl`, and the adapter needs an injected `SelectionResolver` to find the event id and market URL. Without a resolver every submit is refused as unsupported. A feed-backed resolver now exists (`cloudbet_resolver.py`, section 8), but it still cannot identify a player on its own: it needs a player matcher the owner supplies after the read-only live tests, and nothing in the application wires it in.
2. **No other player markets.** Shots, shots on target, assists, passes and tackles have no soccer market key in the documented list, so they map to `Unsupported`. "Anytime goalscorer NO" is unsupported too: the only documented "no" is `no_goal` (nobody scores), a different bet.
3. **Currency code length.** Resolved in code: the core currency code now accepts either 3 to 6 uppercase letters or digits (`EUR`, `USDT`) or a play-money code of the form `PLAY_` plus three uppercase letters, so `PLAY_EUR` can be stored in a `Money` value and the database `currency` columns (unbounded `text`) need no migration. With the default allowed currency the adapter accepts a `PLAY_EUR` intent and sends `currency: "PLAY_EUR"` (covered by an offline unit test). Still NOT verified against the live service: that the account has PLAY_EUR funds (section 6, step 4) and that the service answers a PLAY_EUR placement as the schema says. The accounts row still shows `USDT` by default (`CLOUDBET_ACCOUNT_CURRENCY` overrides it).
4. **History semantics.** The history item schema has no `referenceId`, so a status query trusts the `referenceIds` filter. The docs examples show a `status` field the schema omits; the adapter reads `rejectionCode` first and `status` second. Whether rejected bets are returned by a reference lookup is not stated. Array parameters are sent as repeated keys (`referenceIds=a&referenceIds=b`), the style is not stated (a single id is what the adapter sends).
5. **NOT_FOUND.** Reference ids are guaranteed for one day only, so an empty answer does not prove the bet does not exist. The adapter returns UNKNOWN unless built with `not_found_is_definitive=True`. The owner must decide this after live testing and, if it stays off, an old unresolved intent needs a human decision.
6. **Rate limits for Feed and Account**, the `X-RateLimit-Reset` header for status and history calls (the spec documents it only on place endpoints), and the real timeout behaviour of the place endpoint (how long a PENDING_ACCEPTANCE bet stays pending).
7. **Settlement details.** The result values beyond state COMPLETED are documented in the v4 enum (WIN, LOSS, PUSH, HALF_WIN, HALF_LOSS, PARTIAL, CASHED_OUT) but their use for settlement was not implemented or verified. Settlement stays with the existing paper settlement path.
8. **Feed shapes.** `GET /v2/odds/events` has an inconsistent response schema in the docs, so the adapter uses `/v2/odds/events/{id}`, `/v2/odds/fixtures` and `POST /v2/odds/lines` only. Market key spelling differs in the docs (`soccer.asianHandicap` versus `soccer.asian_handicap`).
9. **Terms.** Account eligibility, geography and the automation clauses were read through a summary in the matrix and must be re-read on the live page (section 6).
10. **Where the key lives in AWS.** Terraform lets only the execution role read `bet-ai/<stage>/bookmaker/*`. The API role cannot read it, so in AWS the accounts row will stay `PENDING_CREDENTIALS` until reads are moved to the execution role. Do not put the key into the API Lambda environment to work around this.

Provenance of test payloads: DOCS_EXAMPLE (copied from the spec examples: history items, balance amount, error bodies) and SYNTHETIC_FROM_SCHEMA (built by hand from the schema: place answers, feed event, currencies). The synthetic ones prove the parser, not the real service.

## 6. Steps the owner must take before enabling live (in this order)

Do not skip a step. A later step does not replace an earlier one.

1. **Account eligibility and terms.** Re-read the live Cloudbet Terms and API terms: https://www.cloudbet.com/en/help/terms. Confirm that you are physically outside every restricted jurisdiction (the United States and territories, the United Kingdom, Curaçao, China, Macau, Hong Kong SAR, Singapore, and per Terms 7.1.3 also Germany and France, plus the rest of the live list), that API betting is allowed for your account (Terms 5.6, 15.5 and 16; automation other than the API is banned and punished with voided bets and a block), that one account per person applies, and what KYC is needed (documented trigger: cumulative deposits of USD 2,200). Record the date and the result in writing. This is not legal advice: use counsel for gambling law where you live.
2. **API key with minimum scope.** Create a Trading key under My account, API (https://www.cloudbet.com/en/player/api). Do not use the Affiliate key (it may serve data a minute stale and is not for trading). Do not rotate keys often (the wiki warns of an undescribed penalty).
3. **Store the key in Secrets Manager** under the prefix `bet-ai/<stage>/bookmaker/` (for example `bet-ai/dev/bookmaker/cloudbet`). Terraform already restricts that prefix to the execution role and a customer managed KMS key (`bookmaker_secret_prefix` output). Never put the key in the repository, `.env` files committed to git, the web app, logs or a chat. For local read-only experiments only, set `CLOUDBET_API_KEY` in your own shell.
4. **Ask Cloudbet support to enable PLAY_EUR test funds** on the account (the docs say they are enabled on request and refillable on request).
5. **Run the read-only live contract tests**: `$env:CLOUDBET_API_KEY = "<key>"; .venv\Scripts\python -m pytest -m live tests/adapters -s`. Read the output and compare it with section 5. Fix the adapter where reality differs.
6. **Run the placement contract tests with PLAY_EUR only.** The core currency code already accepts `PLAY_EUR` (section 5, item 3). The tests are written and cover accept, reject (for example a stake below the minimum), a duplicate reference, and a deliberate timeout followed by a status query. Confirm item 5 (NOT_FOUND) and decide `not_found_is_definitive`. Use tiny stakes.
   * Files: `backend/tests/adapters/test_cloudbet_play_placement.py` (marker `live`) and the helper `backend/tests/adapters/cloudbet_play.py`. The offline test `backend/tests/adapters/test_cloudbet_play_guard.py` runs in every normal run and proves the helper refuses any currency except `PLAY_EUR` before any request.
   * They are skipped unless ALL THREE hold: `CLOUDBET_API_KEY` is set, `CLOUDBET_PLAY_PLACEMENT=1`, and the run selects exactly the live marker (`-m live`). A key alone runs only the read-only tests. A plain `pytest` or `npm run test:backend` run skips them even when both variables are left set in the shell.
   * What they do: check `PLAY_EUR` before any call (and that the account lists it with enough balance for four minimum stakes), find one enabled `soccer.match_odds` selection on a soccer event at least two hours away through Feed v2 reads, then build `CloudbetAdapter` armed with `allowed_currencies={"PLAY_EUR"}` inside the test only. Stake is the feed's `minStake`. Four tests: an accepted bet; a stake below the minimum is rejected (`STAKE_BELOW_MIN` expected); the same referenceId sent again from a fresh adapter gives the same bet id, never a second bet (history by reference shows exactly one); a forced 0.01 second timeout gives SUBMISSION_UNKNOWN, the same adapter refuses to send again, and only status queries follow. Expect up to three accepted PLAY_EUR bets on the account per run.
   * Run from `backend/` in your own shell (never commit the key): `CLOUDBET_API_KEY=<key> CLOUDBET_PLAY_PLACEMENT=1 .venv/bin/python -m pytest -m live tests/adapters/test_cloudbet_play_placement.py -s` (PowerShell: `$env:CLOUDBET_API_KEY = "<key>"; $env:CLOUDBET_PLAY_PLACEMENT = "1"; .venv\Scripts\python -m pytest -m live tests/adapters/test_cloudbet_play_placement.py -s`). Read the printed outcomes and compare them with section 5.
   * Running them changes nothing in the application: LIVE_DISABLED stays, no registry returns `CloudbetAdapter` and no capability becomes SUPPORTED.
7. **Safety review.** Run the `bet-execution-safety-review` skill checklist (`.claude/skills/bet-execution-safety-review/SKILL.md`) against the final change. Items 1 to 6 must all pass. Note that the skill still refers to the earlier TypeScript layout; map each item to the Python files (`backend/src/betai/services/execution.py`, `backend/src/betai/core/state_machine.py`, `backend/src/betai/adapters/`).
8. **A separate, explicit code change** (its own branch, its own review, an ADR recording the owner's written decision as required by ADR 0015) that: sets the per-provider kill switch and trial caps (already built and inert, section 6a) to the owner's chosen values; wires in the feed-backed `SelectionResolver` (already written, section 8) with a player matcher verified in step 5 and a way to look up the recommendation for an intent; registers `CloudbetAdapter` for BET_PLACEMENT in the registry and sets the capability from UNVERIFIED to SUPPORTED only for what step 5 and 6 proved; and relaxes `LIVE_DISABLED` in `betai.services.execution` for Cloudbet only, keeping the per-provider stake cap and daily loss cap (section 6a) for the first live trial. Keep the rejection rate far below the abuse threshold in the Terms (about 80 percent of the last 100 bets).
9. Only then consider real funds, with the smallest stake the owner is comfortable losing.

## 6a. Per-provider kill switch and first-trial caps (built, inert while LIVE is disabled)

Code: `backend/src/betai/core/provider_guard.py` (pure checks) and `provider_guard_check` in `backend/src/betai/services/execution.py`. Tests: `backend/tests/core/test_provider_guard.py` and `backend/tests/api/test_provider_guard_execution.py`.

These are extra safety layers. They can only refuse a bet, never allow one, and they never replace `LIVE_DISABLED`: the execution service still runs the LIVE_DISABLED check first and unchanged, so today no real-money bet can reach Cloudbet whatever these settings say.

When it runs. Inside the locked transaction that stores the intent (the same one that checks the limits), after the LIVE_DISABLED check and before the intent is stored, so a refused bet leaves no intent and no adapter call. It runs for every adapter in LIVE mode and for every known real provider key (`cloudbet`) whatever mode it claims. It never runs for the paper adapter, so paper betting is unchanged.

Settings (environment variables, read at call time; names in `backend/.env.example`):

| Name | Meaning | When unset or invalid |
| --- | --- | --- |
| `BETAI_PROVIDER_CLOUDBET_KILL_SWITCH` | `off` lets the provider through. Any other value keeps it switched off | Killed (refused) |
| `BETAI_PROVIDER_CLOUDBET_MAX_STAKE` | Largest single stake, a decimal string in the cap currency | Cap 0: every bet refused |
| `BETAI_PROVIDER_CLOUDBET_DAILY_LOSS_CAP` | Largest possible loss per local day with this bookmaker | Cap 0: every bet refused |
| `BETAI_PROVIDER_CLOUDBET_CAP_CURRENCY` | The one currency the caps are in (for example `PLAY_EUR`). A stake in any other currency is refused, caps are never converted | Every bet refused |

Other providers use the same pattern (`BETAI_PROVIDER_<KEY>_...`).

Checks, first failure wins (each is BLOCKED with this code, audited as `ACCEPT_BLOCKED` and raises a RISK_LIMIT notification):

1. `PROVIDER_KILLED`: the kill switch is not `off`.
2. `PROVIDER_CAP_CURRENCY`: no valid cap currency, or the stake is in another currency.
3. `PROVIDER_STAKE_CAP`: the stake is above the stake cap (or not above zero).
4. `PROVIDER_DAILY_LOSS_CAP`: worst case. Today's realised net loss (settlements since local midnight in `appearance.timeZone`) plus the stakes of ALL open bets with this bookmaker, whenever they were placed, plus this stake must not exceed the cap. An open bet from an earlier day can still settle as a loss today, so it counts too. It covers every bet of the user with this bookmaker in the cap currency, whatever the mode; counting more only makes the cap stricter.

Amounts are `Decimal`, never `float`. The settings are not secrets, but they are operational controls: in AWS set them on the execution function only, and treat a change as a reviewed change.

## 7. Operating notes

* A bet in SUBMISSION_UNKNOWN stays blocked until a status query resolves it. The reconciliation job calls `get_status` with the idempotency key. With `not_found_is_definitive` off, a bet Cloudbet cannot find stays UNKNOWN and needs a human decision.
* Never resend a submission by hand with the same or a new key before checking the status in the Cloudbet account.
* Disconnecting: delete the secret (recovery window applies) and revoke the key in the Cloudbet account first if it may be exposed (see `docs/SECURITY.md` incident steps).

## 8. Selection resolver backed by feed data (LOCKED, not wired in)

Code: `backend/src/betai/adapters/cloudbet_resolver.py`. Tests: `backend/tests/adapters/test_cloudbet_resolver.py` (mocked HTTP, synthetic feed payloads built from the Feed v2 schema, fictional teams and players, no network).

What it does. `FeedSelectionResolver.resolve(SelectionQuery)` takes what bet-ai knows about a bet (the fixture, the player and the internal `MarketSpec`, plus the recommendation's expiry and an optional known Cloudbet event id; `SelectionQuery.from_recommendation` builds one) and returns exactly one of:

* `ResolvedSelection`: Cloudbet event id, `marketUrl`, the current price from `POST /v2/odds/lines` (a `Decimal`, never the bet-ai quote), min and max stake, and the UTC time it was checked.
* `UnresolvedSelection` with a code and a plain reason. The bet must not be sent.
* `Unsupported` (from `map_market`) for every market except anytime goalscorer YES, with no feed call.

It only uses the read methods `fixtures_on`, `event_odds` and `selection_line` of `CloudbetReadAdapter`, and only the shapes in `cloudbet_models.py`. Each resolution makes at most 1 fixtures call, 5 event calls and 1 line call, all under the shared 2 requests per second limit.

How it matches, and when it refuses (never guesses):

| Step | Rule | Unresolved code |
| --- | --- | --- |
| Market | Only `soccer.anytime_goalscorer` (anytime goalscorer YES, no line) | `Unsupported` |
| Player matcher | The player outcome format is undocumented (section 5, item 1), so a `PlayerOutcomeMatcher` must be supplied. `ExactMarketUrlMatcher` maps a bet-ai player id to a `marketUrl` the owner copied from the live feed, compared character for character. Without a matcher nothing resolves | `NO_PLAYER_MATCHER` |
| Freshness before reading | The fixture must be SCHEDULED, kickoff must be in the future, the recommendation must not have expired | `FIXTURE_NOT_OPEN`, `STALE` |
| Event | With a known event id, that event is read. Otherwise the fixtures of the kickoff's UTC day are listed and only events whose `cutoffTime` equals the kickoff to the second are read (UNVERIFIED assumption: cutoff equals kickoff). The feed `home.name` and `away.name` must equal the bet-ai team names, ignoring only case and repeated spaces. Exactly one event must match, more than 5 candidates is refused, and the answer must carry the requested id | `EVENT_NOT_FOUND`, `EVENT_AMBIGUOUS`, `EVENT_MISMATCH` |
| Event status | Only `TRADING` (the schema example value) counts as open for pre-match bets | `FIXTURE_NOT_OPEN` |
| Market and outcome | The event must carry the goalscorer market. Exactly one selection in it must satisfy the matcher and belong to the mapped key (`market_url_from_feed`). It must be `SELECTION_ENABLED` and not a LAY side | `MARKET_NOT_FOUND`, `OUTCOME_NOT_FOUND`, `OUTCOME_AMBIGUOUS`, `OUTCOME_NOT_AVAILABLE` |
| Price | The line answer must have a price above 1, status `SELECTION_ENABLED`, and (if it names one) the same `marketUrl`. A line answer without a price is refused | `PRICE_MISSING`, `OUTCOME_NOT_FOUND` |
| Freshness after reading | The feed reads must finish within 30 seconds (configurable), and the event's `cutoffTime` must be present and in the future | `STALE` |
| Errors | Any HTTP, transport or shape error, with the reason scrubbed of secrets | `FEED_ERROR` |

Wiring. `as_selection_resolver(resolver, lookup)` adapts it to the adapter's `SelectionResolver` protocol: an intent becomes a `CloudbetSelection` only when `lookup(intent.recommendation_id)` finds the selection and it resolves exactly; anything else is `None`, which makes `submit` refuse. Only tests use it (with an adapter armed inside the test). No production module imports `cloudbet_resolver`, a test checks that, and the four locks of section 4 are unchanged. Wiring it in belongs to the separate change in section 6, step 8.
