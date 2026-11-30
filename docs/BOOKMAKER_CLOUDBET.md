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

1. **Player outcome key.** `soccer.anytime_goalscorer` has the dynamic outcomes `dynamic.player` and `dynamic.no_goal`. How a specific player is written inside `marketUrl` is not documented. The mapper therefore says the outcome must be copied from the feed's selection `marketUrl`, and the adapter needs an injected `SelectionResolver` to find the event id and market URL. Without a resolver every submit is refused as unsupported. There is no resolver in the application today.
2. **No other player markets.** Shots, shots on target, assists, passes and tackles have no soccer market key in the documented list, so they map to `Unsupported`. "Anytime goalscorer NO" is unsupported too: the only documented "no" is `no_goal` (nobody scores), a different bet.
3. **Currency code length.** The core schema accepts only 3 to 6 uppercase letters or digits for a currency, so `PLAY_EUR` (8 characters with an underscore) cannot be stored in a `Money` value. With the default allowed currency the full adapter therefore rejects every real intent. The test currency check in code is correct but cannot be exercised end to end until the core schema is changed (core is out of scope for this work package). The accounts row shows `USDT` by default (`CLOUDBET_ACCOUNT_CURRENCY` overrides it) for the same reason.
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
6. **Write and run placement contract tests with PLAY_EUR only.** First change the core currency code so `PLAY_EUR` is representable (section 5, item 3). Test accept, reject (for example a stake below the minimum), a duplicate reference, and a deliberate timeout followed by a status query. Confirm item 5 (NOT_FOUND) and decide `not_found_is_definitive`. Use tiny stakes.
7. **Safety review.** Run the `bet-execution-safety-review` skill checklist (`.claude/skills/bet-execution-safety-review/SKILL.md`) against the final change. Items 1 to 6 must all pass. Note that the skill still refers to the earlier TypeScript layout; map each item to the Python files (`backend/src/betai/services/execution.py`, `backend/src/betai/core/state_machine.py`, `backend/src/betai/adapters/`).
8. **A separate, explicit code change** (its own branch, its own review, an ADR recording the owner's written decision as required by ADR 0015) that: adds a per-provider kill switch; provides the `SelectionResolver` backed by feed data; registers `CloudbetAdapter` for BET_PLACEMENT in the registry and sets the capability from UNVERIFIED to SUPPORTED only for what step 5 and 6 proved; and relaxes `LIVE_DISABLED` in `betai.services.execution` for Cloudbet only, with a per-provider stake cap and daily loss cap for the first live trial. Keep the rejection rate far below the abuse threshold in the Terms (about 80 percent of the last 100 bets).
9. Only then consider real funds, with the smallest stake the owner is comfortable losing.

## 7. Operating notes

* A bet in SUBMISSION_UNKNOWN stays blocked until a status query resolves it. The reconciliation job calls `get_status` with the idempotency key. With `not_found_is_definitive` off, a bet Cloudbet cannot find stays UNKNOWN and needs a human decision.
* Never resend a submission by hand with the same or a new key before checking the status in the Cloudbet account.
* Disconnecting: delete the secret (recovery window applies) and revoke the key in the Cloudbet account first if it may be exposed (see `docs/SECURITY.md` incident steps).
