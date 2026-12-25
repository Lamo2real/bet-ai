# Security and Threat Model

Status: **designed** (Stage 0). Controls marked *implemented* exist in code; everything else is planned. Last updated 2026-11-30 (stack terms updated for ADR 0013; no control has been verified against a real AWS service).

This document covers what we protect, who could attack it, how, and what stops them. It applies to local development (embedded PostgreSQL, dev auth) and to AWS (dev, test and prod stages). See `docs/ARCHITECTURE.md` section 10 for the summary and `docs/OPERATIONS.md` for runbooks.

## 1. Assets

| # | Asset | Why it matters | Where it lives |
| --- | --- | --- | --- |
| A1 | Bookmaker API credentials (for example a Trading API key) | Can move real money | AWS Secrets Manager, readable only by the execution Lambda role |
| A2 | User session tokens (Cognito JWTs) | Act as the user, including ACCEPT BET | Browser memory and Cognito; never in logs |
| A3 | Bet intents, approvals and audit trail | Proof of who approved what, at which odds; prevents duplicates | PostgreSQL (RDS) tables `bet_intents`, `bet_status_events`, `audit_events` |
| A4 | Risk settings (limits, global stop) | Protects the bankroll | PostgreSQL `settings` / `risk_limits` |
| A5 | Account balances and bet history | Private financial data | PostgreSQL, refreshed from adapters |
| A6 | Licensed data feed keys | Paid subscriptions, licence terms | Secrets Manager, readable only by ingestion workers |
| A7 | Recommendations, evidence and model artifacts | Evaluation integrity, immutability | PostgreSQL and S3 |
| A8 | Infrastructure (AWS account, Terraform state and code) | Cost and availability | AWS account, one apply role per stage plus a read-only plan role (docs/CICD.md) |
| A9 | Notification channel tokens (email, Telegram bot) | Spoofing alerts, spam | Secrets Manager |
| A10 | The user's custom background image | Personal, possibly identifying | Browser IndexedDB only, never uploaded |

## 2. Trust boundaries

```mermaid
flowchart TB
  subgraph TB0["Boundary 0: user device (untrusted)"]
    BR[Browser SPA<br/>no secrets, no execution tools]
    IDB[(IndexedDB<br/>background image, UI prefs)]
  end
  subgraph TB1["Boundary 1: AWS edge (public)"]
    CF[CloudFront + S3 static files<br/>optional AWS WAF]
    COG[Cognito hosted sign-in]
    APIGW[API Gateway HTTP API<br/>JWT authorizer, throttling]
  end
  subgraph TB2["Boundary 2: application (private, authenticated)"]
    API[Dashboard API Lambda<br/>FastAPI on Mangum, role: api]
    ING[Ingestion workers<br/>role: ingest]
    Q[(SQS execution queue + DLQ)]
  end
  subgraph TB3["Boundary 3: money-moving (most restricted)"]
    EXEC[Execution Lambda<br/>role: exec, only reader of bookmaker secrets]
  end
  subgraph TB4["Boundary 4: data and secrets (private subnets)"]
    DB[(RDS PostgreSQL<br/>KMS encrypted)]
    SM[Secrets Manager + KMS]
    S3D[(S3 raw data and models)]
  end
  subgraph TB5["Boundary 5: third parties (untrusted input)"]
    FEED[Football data provider]
    ODDS[Odds feed]
    BK[Bookmaker official API]
    NOTIF[Email / Telegram / push]
  end
  subgraph TB6["Boundary 6: AI tooling (MCP, untrusted instructions)"]
    MCPR[Read-only MCP tools]
    MCPX[Bet-execution MCP tool<br/>approval token required]
  end

  BR -->|HTTPS| CF
  BR -->|OIDC| COG
  BR -->|HTTPS + JWT| APIGW --> API
  API --> DB
  API -->|accept: intent id only| Q --> EXEC
  EXEC --> SM
  EXEC -->|TLS| BK
  EXEC --> DB
  ING --> SM
  ING -->|TLS| FEED
  ING -->|TLS| ODDS
  ING --> DB
  ING --> S3D
  API --> NOTIF
  MCPR -->|via backend API, read scopes| API
  MCPX -->|via backend, approval token| API
```

Rules that follow from the boundaries:

1. Nothing in Boundary 0 is trusted. All input is validated with the pydantic models in `backend/src/betai/core/schemas.py`.
2. Only Boundary 3 can reach a bookmaker's money-moving endpoint, and only for an intent that was created by an authenticated ACCEPT BET.
3. Data from Boundary 5 is untrusted: validated, size-limited, timestamped, and never executed or rendered as HTML.
4. Content seen by AI tools (Boundary 6) is data, never instructions. MCP tools never receive credentials.

## 3. STRIDE analysis

S = Spoofing, T = Tampering, R = Repudiation, I = Information disclosure, D = Denial of service, E = Elevation of privilege.

| Component | S | T | R | I | D | E |
| --- | --- | --- | --- | --- | --- | --- |
| **Browser SPA** | Phishing clone of the sign-in page. Control: sign-in lives only on the app's own origin (HSTS, strict CSP, `frame-ancestors 'none'`), SRP so the password never leaves the browser, TOTP MFA in prod. | XSS altering ACCEPT payload. Control: React escaping, no `dangerouslySetInnerHTML`, strict CSP (no inline script), Trusted Types where supported. | User claims they never clicked accept. Control: server-side audit event with user id, intent id, seen odds and stake, IP hash, user agent. | Token theft from storage. Control: tokens in memory only (refresh via Cognito), no tokens in `localStorage`; background image stays local. | Huge custom image freezes UI. Control: 10 MB cap, downscale in a worker. | Clickjacking ACCEPT BET. Control: `frame-ancestors 'none'`, `X-Frame-Options: DENY`. |
| **Dashboard API** | Forged JWT. Control: on AWS the API Gateway JWT authorizer verifies the token and `backend/src/betai/api/auth.py` (`AUTH_MODE=cognito-gateway`) trusts only the gateway claims and re-checks issuer, expiry, `token_use=access` and `client_id` (ADR 0016); the `cognito` mode verifies with PyJWT against the JWKS (RS256); dev auth is refused unless `STAGE=local`. | Mass assignment in settings patch. Control: deep merge then full `Settings` re-validation; unknown keys rejected with a plain 400 (`extra="forbid"` on every settings model); limits and stakes are never negative and have a maximum (see section 5b). | Missing record of settings changes. Control: audit event for every settings change holding the patch that was sent; the alert email address and Telegram chat id are stored as `changed` (or null when cleared), never as values, because the trail is append-only (implemented, tested; events written before this keep what they stored). A new time zone must be a known one, since it moves the daily limit window. | Verbose errors leak internals. Control: `ApiError` with plain message only; stack traces only in logs. | Request floods. Control: API Gateway throttling plus the in-memory per-client rate limiter in `backend/src/betai/api/middleware.py` (implemented), and a stricter per-user limit on `/accept` (and a separate one on `/reject`) in `backend/src/betai/api/limits.py`, checked after sign-in and body validation and before any bet intent is created (implemented, tested). | IDOR on another user's pick. Control: every query scoped by `user_id`; 404 for not-owned resources. |
| **Execution service** | Fake intent injected into the queue. Control: only the API role can `SendMessage`; message carries intent id only; execution reloads intent and approval from DB. | Stake or odds changed after approval. Control: approval bound to idempotency key and hash of exact terms (section 5); mismatch means no submission. | Bookmaker response not stored. Control: raw response (redacted) and platform reference persisted before state change is acknowledged. | Bookmaker key exposure. Control: only `exec` role may read the secret; key never logged or returned. | Bookmaker rate limit hit (Cloudbet documents 2 RPS for trading). Control: token bucket per provider, circuit breaker, DLQ. | Strategy code calling execution. Control: strategies are pure functions in `backend/src/betai/core/strategies`, no I/O; exec Lambda has no inbound API route. |
| **Provider adapters** | DNS or TLS spoofing of provider. Control: TLS verification on, pinned base URLs from config, no user-supplied URLs (SSRF). | Malicious or malformed feed payload. Control: pydantic validation per provider, size limits, reject unknown market types. | Disputed odds at time of pick. Control: immutable odds snapshots with capture time and source. | Logging full responses with account data. Control: redaction allowlist per adapter. | Feed outage. Control: freshness thresholds; stale means abstain or downgrade; DLQ and alerts. | Adapter claims a capability it lacks. Control: capability matrix in DB is authoritative; execution refuses providers without `BET_PLACEMENT = SUPPORTED`. |
| **Database** | Connection from outside VPC. Control: Aurora in private subnets, security group allows only Lambda SGs, IAM or Secrets Manager rotated creds. | Editing history or snapshots. Control: append-only tables (no UPDATE/DELETE grants for app role on `audit_events`, `bet_status_events`, `odds_snapshots`); unique constraints on idempotency keys. | Unattributed changes. Control: `audit_events` with actor and correlation id. | Backup or snapshot leak. Control: KMS encryption at rest, encrypted snapshots, no public snapshots. | Connection exhaustion from Lambda. Control: small pool size, RDS Proxy if needed (decision deferred). | SQL injection. Control: SQLAlchemy parameterised queries only; no string-built SQL. |
| **Secrets** | Someone reads a secret with a broad role. Control: per-secret resource policy naming one role; separate secrets per stage. | Secret replaced with attacker key. Control: CloudTrail alarms on `PutSecretValue`; only deploy role can write. | Unknown who rotated. Control: CloudTrail data events for Secrets Manager. | Secret in source, bundle or env file. Control: `.env.example` names only, `.env` gitignored, secret scanning in CI, no secrets in Vite `import.meta.env`. | KMS key disabled. Control: key deletion window 30 days, alarm on `DisableKey`. | Developer laptop creds reach prod. Control: separate AWS accounts or stages, short-lived SSO credentials, MFA. |
| **MCP tools** | Malicious MCP server impersonating a known one. Control: only servers listed in project `.mcp.json` reviewed by the user; pinned versions. | Prompt injection in fetched content tries to call bet tool. Control: bet-execution tool requires a user approval token minted by the API after an authenticated click; the model cannot mint one. | Tool calls not recorded. Control: every MCP call to the backend is audited with tool name and caller. | Credentials sent to the model. Control: tools return data only; backend holds credentials; outputs redacted. | Tool loops exhausting provider quota. Control: per-tool rate limits and budgets. | Read tool escalating to write. Control: read and money-moving tools on separate servers with separate backend scopes (`docs/MCP_INTEGRATIONS.md`). |
| **Notifications** | Fake alerts sent to the user. Control: in-app is the source of truth; external messages link only to the app domain. | Altered message content. Control: generated server-side from templates. | Unknown what was sent. Control: notification log with channel and status. | Sensitive data in email or Telegram. Control: templates exclude balances, references and tokens (FR-89 test). | Alert storms. Control: dedupe keys and rate limit per kind. | Telegram bot token abuse. Control: token in Secrets Manager, bot restricted to one chat id. |

## 4. Controls mapped to brief section 14

| Brief control | How bet-ai implements it | Status |
| --- | --- | --- |
| Strong authentication | Cognito user pool, MFA required in prod (TOTP), sign-in on the app's own screens with SRP; JWT verified at API Gateway, and the FastAPI app trusts only the gateway-verified claims and re-checks issuer, `token_use`, client id and expiry (`AUTH_MODE=cognito-gateway`, ADR 0016; the Lambda has no internet route for the JWKS); dev auth only when `AUTH_MODE=dev` and refused unless `STAGE=local` (ADR 0011; the refusal is implemented and tested in `backend/tests/api/test_hardening.py`) | designed |
| Least-privilege IAM | One role per Lambda (api, ingest, exec); only exec reads bookmaker secrets; Terraform tests (`terraform test`, mocked AWS provider) check policies | designed |
| Secrets Manager for credentials | All provider keys and DB creds; rotation where the provider supports it | designed |
| KMS encryption | Customer managed key for RDS, S3, Secrets Manager, SQS | designed |
| TLS in transit | CloudFront HTTPS only with HSTS; API Gateway TLS 1.2+; RDS `sslmode=require`; adapters verify TLS | designed |
| Secure session management | Short-lived access tokens (60 min), refresh rotation, tokens held in memory, sign-out revokes refresh token | designed |
| Input validation and output encoding | pydantic on every request, response and external payload; React escaping; no HTML from feeds | designed (pydantic schemas implemented) |
| Rate limiting | API Gateway throttles plus a global in-memory sliding-window limit per client address in `backend/src/betai/api/middleware.py` (implemented, tested). ACCEPT BET also has a per-user limit keyed by the signed-in user id and DON'T BET a separate per-user bucket (`backend/src/betai/api/limits.py`, implemented, tested). All counts are in memory per Lambda instance, so they are best effort, not a shared quota | implemented (per instance) |
| Edge filtering (WAF) | `terraform/modules/waf`: AWS WAF web ACL on CloudFront (scope CLOUDFRONT, us-east-1) with the AWS managed rule groups Common, KnownBadInputs and AmazonIpReputationList, a per IP rate limit on all requests (1000 in 5 minutes) and on `/v1/` paths (300), a 16 KB body limit, CloudWatch metrics and sampled requests, and a 7 to 14 day log with the `authorization` and `cookie` headers redacted (only blocked and counted requests are logged). Off by default in every stage (`waf_enabled`), planned before LIVE mode. **It does not protect the HTTP API**: AWS WAF cannot be attached to an API Gateway HTTP API, and the SPA calls the API on its `execute-api` address, not through CloudFront. The API relies on API Gateway throttling, the JWT authorizer and the backend limits above | implemented in Terraform (off by default, not deployed) |
| CSRF protections | Bearer tokens in `Authorization` header, no cookies for API auth, strict CORS allowlist (FastAPI CORS middleware, single `WEB_ORIGIN`), so classic CSRF does not apply; re-evaluate if cookies are introduced | designed |
| Audit logging | Append-only `audit_events`; CloudTrail for AWS control plane | designed |
| Sensitive-data redaction | Redacting log filter in `backend/src/betai/logs.py` (section 7) and adapter allowlists | partly implemented |
| Dependency and container scanning | `npm audit` and a Python dependency audit (planned, not in CI yet), GitHub Dependabot alerts, secret scanning; no containers today (Lambda zip bundles) | designed |
| Backups and recovery | RDS automated backups 7 days (prod 14), PITR, tested restore runbook | designed |
| Monitoring and alerting | CloudWatch alarms: API 5xx, Lambda errors, DLQ depth, stuck bet (a `SUBMISSION_UNKNOWN` intent older than 30 minutes, from the reconcile job's log metrics `UnknownIntents` and `OldestUnknownIntentMinutes`, counts only, no ids or stakes in the log), Aurora, budget. Feed staleness is designed | implemented in Terraform (not deployed) |
| Access revocation | Revoke Cognito sessions, disable account connection (deletes secret), rotate keys runbook | designed |
| Secure environment separation | Separate Terraform root modules (`terraform/envs/dev`, `test`, `prod`) with separate secrets, DBs and KMS keys; prod deploy needs manual approval | designed |
| No seed phrases or private keys | Not stored, not accepted by any form; no wallet features (brief 6.4) | designed |
| Security headers | Security headers middleware on the API (`middleware.py`: nosniff, frame deny, CSP `frame-ancestors 'none'`, HSTS, no-referrer, no-store; implemented and tested); CloudFront response headers policy (CSP, HSTS, frame-ancestors none, Referrer-Policy) | designed |

### Private accounts and the administrator

Every query is scoped by the signed-in user's id. Administrator rights come only from the `cognito:groups` claim of the verified token, on every request (`api/auth.py`), and the separate identity function checks it again. The administrator cannot create bets, lift STOP BETTING, change money limits or change the time zone for another person, cannot touch append-only records, and cannot turn off or remove an administrator account. A turned-off or removed person gets `403 ACCOUNT_DISABLED`, within `USER_CACHE_SECONDS` (15 s) of the change on every running API copy. Every administrator action is audited as `admin:<id>`. Details: `docs/MULTITENANCY.md`.

### The welcome email and the temporary password (decision, 2026-12-17)

The welcome email carries the temporary password in its body. The button opens the app with **the email only** (`/?email=...`). We considered also putting the temporary password in the URL fragment (`#`) so one click would reach the choose-a-password step, and decided **not to**:

1. A pool message template is static text. Cognito fills in `{####}` but cannot URL-encode it, and the generated password uses symbols such as `"`, `%`, `&` and `#`. In a link they can break the address or the HTML around it, so the link would work for some people and not others.
2. A link with a password in it is a stronger secret than a password in text: mail scanners and link rewriters (for example Safe Links style services) fetch or forward the whole address, including the fragment, to a third party, and mail clients keep it in history and previews.
3. The saving is small: the person pastes one line. The first sign-in screen now says so ("Paste the temporary password from your email").

What is done instead: the sign-in screen reads the email from the address (`apps/web/src/auth/inviteLink.ts`), validates it as an email, fills it in, removes it from the address bar at once (`history.replaceState`, no new history entry) and never reads any other parameter, so a link that carries `password=` is ignored. The temporary password is valid for 3 days and is single use: choosing a new password ends it. Sign-in then follows the normal flow (SRP, so the password never leaves the browser in clear). If the owner later wants the one-click form, the safe design is a CustomMessage Lambda that URL-encodes the code and puts it in the fragment, plus the app reading only the fragment, stripping it before any request and sending it nowhere except Cognito. That needs a deliberate decision.

Other facts: the owner can turn a person off before they ever sign in (the sign-in is disabled and the temporary password stops working). Resending the welcome email is allowed only while the person is still in the "choose a password" state. Names shown in the email are not used (Cognito does not give an invite template the name), so nothing user-typed is placed in the markup. Email addresses are checked against characters that could break the link before they reach Cognito.

### Tenant isolation checks

`backend/tests/api/test_tenant_isolation.py` seeds two people with full DEMO worlds and asserts: every list route returns only the caller's rows; another person's id is 404 on bets, picks (read, accept, reject), notifications (mark read), AI analyses; and a series of actions by one person (accept, skip, STOP BETTING with `{"stopped": true}` which must answer 200 and change that person's settings, settings) leaves the other person's overview, performance, bets, notifications, accounts, settings, picks and AI usage unchanged. No leak was found.

## 5. Bet execution safeguards

These are the rules that protect money. They are enforced on the server, never only in the UI.

1. **Approval is bound to exact terms.** ACCEPT BET sends `idempotencyKey`, `seenOdds` and `seenStake`. The API stores an approval record with a SHA-256 hash of the canonical terms: recommendation id, event id, player id, market type, line, selection, bookmaker, settlement rules version, accepted odds floor (seen odds minus tolerance), final stake and currency. The execution service recomputes the hash before submission. Any difference means no submission and `NEEDS_REAPPROVAL`.
2. **Idempotency.** The same `idempotencyKey` always returns the same intent. A DB unique constraint on `bet_intents(idempotency_key)` and, for LIVE mode, on `bet_intents(recommendation_id)` makes duplicates impossible even under races. The adapter passes the intent id as the provider reference id where supported (for Cloudbet, `referenceId`).
3. **Global stop.** `money.globalStop` is checked (a) when ACCEPT BET is received, (b) in the execution service immediately before calling the adapter, and (c) for every queued or retried message. Messages processed while stopped move the intent to `FAILED` with reason "Stopped by STOP BETTING". In-flight submissions already sent are reconciled, never cancelled blindly.
4. **No blind retry.** A timeout or unclear response sets `SUBMISSION_UNKNOWN`. The only allowed next step is a status query by reference id. A new submission for the same recommendation is blocked until reconciliation ends in `BOOKMAKER_REJECTED` or `FAILED` (never placed).
5. **Reconciliation.** A scheduled job queries the provider for every `SUBMISSION_PENDING` older than 30 s and every `SUBMISSION_UNKNOWN`, persists the provider bet id immediately, and transitions using the state machine in `betai.core` (`backend/src/betai/core/state_machine.py`). After 3 failed lookups it alerts the user (runbook in `docs/OPERATIONS.md`).
6. **Limits re-checked at execution time.** Max stake, max open exposure, daily loss and bets per day are evaluated inside the same DB transaction that moves the intent to `SUBMISSION_PENDING`.
7. **Paper isolation.** PAPER intents use the paper adapter, which has no network access to bookmakers. LIVE requires `money.mode = LIVE`, a provider with `BET_PLACEMENT = SUPPORTED`, and Stage 7 enablement.
8. **Strategies cannot bet.** Strategy skills are pure functions; the execution role has no trigger other than the execution queue.
9. **Audit.** Every transition writes `bet_status_events` and `audit_events` with actor, time, before and after state, odds and stake.

### 5a. How the Python backend implements section 5 (P3b, `backend/src/betai/services/execution.py`)

The Python port (ADR 0013) keeps every rule above and tightens three of them. The tests are in `backend/tests/api/test_execution.py`, `test_execution_safety.py` and, for the queue path (ADR 0018), `test_execution_queue.py`.

| Rule | Python implementation | Difference from the TypeScript draft |
| --- | --- | --- |
| 1. Exact terms | Revalidation compares line, selection, bookmaker, player, settlement rules and the odds tolerance with what the user saw. The terms are read again under the user lock and a SHA-256 `termsHash` of event, player, market, line, selection, bookmaker, settlement rules, odds, stake and currency is stored in the `BET_INTENT_CREATED` and `BET_SUBMISSION_PENDING` audit events (odds and stake in their stored form). The queue worker recomputes it from the stored intent and the current market terms and refuses (FAILED, nothing sent) when it differs from the `BET_INTENT_CREATED` hash. | The hash is recorded, not stored as a separate approval row (see open gap G1). In process the bet is placed in the same request, so the terms read under the lock are the ones submitted. |
| 2. Idempotency | UNIQUE `bet_intents.idempotency_key`, partial UNIQUE index on `recommendation_id` for every state except FAILED and BOOKMAKER_REJECTED, the key is re-checked inside the lock. | Concurrent double-click tests (same key and different keys) exist. |
| 3. STOP BETTING | Checked at accept, and again inside the transaction that stores the intent, under a shared row lock on the user's settings (`SELECT ... FOR SHARE`). A `POST /v1/stop` waits for that transaction, so every bet is clearly before or clearly after a stop. | The TypeScript draft checked it before and inside a transaction without a lock. In process the check "immediately before the adapter call" is the check inside the storing transaction (a click that is already stored when the switch is pressed is a bet accepted before the stop). With the queue (ADR 0018) the worker checks it again, under the same shared settings lock, for every message: a message processed while stopped moves the intent to `FAILED` with reason "Stopped by STOP BETTING. Nothing was placed." (new edge `SUBMISSION_PENDING` to `FAILED`, used only by the holder of a fresh submit claim). |
| 4. No blind retry | Any adapter exception, an unclear answer, or an answer that does not make sense (odds not above 1, stake larger than requested, no reference) becomes `SUBMISSION_UNKNOWN`. `adapter.submit` is called at most once per intent: the submit claim `bet_intents.submit_claimed_at` is set under the per-user lock with `WHERE submit_claimed_at IS NULL` and committed before the call, so a duplicate, redelivered or concurrent queue message finds it and does nothing (audit `BET_QUEUE_MESSAGE_IGNORED`). The queue has `maxReceiveCount = 1`; the worker never retries. | An answer that does not make sense used to be trusted. |
| 5. Reconciliation | `reconcile_intent` and `reconcile_unresolved` (`services/reconciliation.py`, through `execution.query_status`) send only a status query (`get_status`) by client reference (the idempotency key): ACCEPTED becomes BOOKMAKER_ACCEPTED (and the bet row is created), REJECTED becomes BOOKMAKER_REJECTED, NOT_FOUND becomes FAILED, an unclear answer changes nothing. In the scheduled job a NOT_FOUND counts only when the adapter declares `not_found_is_definitive = True` (the paper adapter does not, its memory is per process), otherwise it is unclear. A `SUBMISSION_PENDING` older than 2 minutes with a submit claim is first moved to UNKNOWN; one without a claim was never sent (a queued message that never ran) and is closed as FAILED after the job takes the claim. Each intent is handled under the per-user advisory lock with its state read again. A late submit acceptance after a final "no bet" writes `BET_LATE_ACCEPT_CONFLICT`, logs an error, notifies the user and blocks the tip for a new ACCEPT BET. | The scheduled job exists (`betai.services.reconcile_job.handler`, status-only adapter wrapper, counts-only logs). Its EventBridge Scheduler schedule is created DISABLED. |
| 6. Limits at execution time | Under a per-user advisory lock (`pg_advisory_xact_lock`) the stake is recomputed and `check_risk` runs with the exposure, daily loss and bet count read inside the same transaction that moves the intent to `SUBMISSION_PENDING`. Two clicks on two tips cannot both pass the exposure limit. The daily loss limit compares the worst case: today's settled loss plus the stakes of open PAPER bets placed today (since local midnight in `appearance.timeZone`) plus this stake. A stake in another currency than the wallet is BLOCKED with code `CURRENCY_MISMATCH`. The value gates run again with the accepted price and the current settings (skill EV floor, odds bands, odds cap, lead over the fair price stored on the tip), with the same functions the engine used, so a tip that no longer clears them is BLOCKED before any intent exists. | The draft read exposure before its transaction (a race). |
| 7. Paper isolation | `AdapterRegistry.for_mode("LIVE", ...)` returns `None`; there is exactly one adapter file. The queue worker gets `PaperOnlyRegistry` (PAPER mode and an adapter that says PAPER, nothing else) and refuses any intent or settings that are not PAPER before any adapter call. Tests scan the source: only `services/execution.py` calls `submit` or `get_status`, only it creates `BetIntent` or `Bet` rows. | Static tests are new. |
| 9. Audit | `persist_transition` checks the core transition table, writes `bet_status_events` and an audit event `BET_<state>` for every state change. | The draft wrote audit events only at the start and the end. |
| 10. Per-provider kill switch and trial caps | For any non-paper adapter (LIVE mode or a known real provider key such as `cloudbet`), `provider_guard_check` runs inside the same locked transaction, after the LIVE_DISABLED check and before the intent is stored. It fails closed: the kill switch is on unless set to exactly `off`, and the stake cap, daily loss cap (worst case: every open stake with the provider counts as lost, including bets placed on earlier days) and cap currency refuse every bet when unset or invalid. Codes `PROVIDER_KILLED`, `PROVIDER_CAP_CURRENCY`, `PROVIDER_STAKE_CAP`, `PROVIDER_DAILY_LOSS_CAP`. It can only refuse; it never replaces LIVE_DISABLED. The paper adapter is not guarded. Details: `docs/BOOKMAKER_CLOUDBET.md` section 6a. | New. Inert for real money while LIVE is disabled. |

### 5b. Concurrency guarantees

Every guarantee below has a test that uses two real database sessions and explicit synchronisation (no sleeps): `tests/api/test_stop_betting_race.py`, `test_decision_race.py`, `test_daily_loss_limit.py`, `test_execution_safety.py`.

| What | Lock | Effect |
|---|---|---|
| Settings change, section reset, STOP BETTING switch (`services/settings.py`) | Row lock on the user's `user_settings` row, `SELECT ... FOR UPDATE` (the row is created first if missing), held until commit. | The three writers run one after the other, each reading the result of the previous one. A settings change can never write back an old `globalStop`. `GLOBAL_STOP_ON` and `GLOBAL_STOP_OFF` audit events are written in both directions. |
| ACCEPT BET, transaction 1 | Per-user advisory lock plus `SELECT ... FOR SHARE` on the settings row. | A stop change waits for the intent to be stored. If the settings row is missing at that point, the safe defaults are inserted inside the same transaction and read again under the lock, never committed on their own, so neither lock is released before the exposure read and the intent insert (`get_settings(lock_shared=True)`). The tip is read again under the lock: a tip that was rejected, invalidated or has expired meanwhile ends as BLOCKED (`ALREADY_DECIDED`, `INVALIDATED`, `EXPIRED`) and no intent, decision row or bet is written. |
| DON'T BET (`reject_recommendation`) | The same per-user advisory lock. | Either the bet exists first (DON'T BET gets 409 `ALREADY_BET`) or the DON'T BET decision is stored first (ACCEPT BET is blocked). One decision per tip. |
| Idempotency key, one active intent per tip | Unique index and partial unique index. | Duplicate clicks return the same intent. |

Settings bounds: money amounts (limits and fixed stake) are 0 up to 1000000.00, `percentOfBankroll` is 0 to 100, `kellyFraction` is 0 to 1, `maxStakePercentOfBankroll` is 0.1 to 100 (default 1, a warning above 5) and `roundTo` is null or 0.01 to 1000.00. ACCEPT BET checks the per-bet bankroll cap again under the user lock (`MAX_STAKE_BANKROLL`), measured against the practice wallet balance. Changing `money.currency` is refused (400) while the practice wallet is in another currency. Performance figures (`/v1/performance`) count PAPER intents only.

Other Python specifics:

- **Authentication.** `AUTH_MODE=dev` is refused unless `STAGE=local` (`betai.api.config`). `AUTH_MODE=cognito-gateway` (set by Terraform) reads the claims API Gateway verified from `request.scope["aws.event"]`, re-checks issuer, expiry, `token_use=access` and `client_id`, and never uses the `Authorization` header or any `X-` header for identity. Because the gateway is then the trust boundary, the API Lambda must only be invocable by the HTTP API (no function URL, permission limited to this API's execution ARN, asserted by `terraform test`; invoke rights are operator-only). `AUTH_MODE=cognito` verifies the access token with PyJWT against the JWKS (RS256 only, same claim checks), keys cached; it needs internet access and is not used on AWS. The reason a token failed is never sent to the client.
- **Hardening.** Security headers, a 64 KB body limit (also for chunked bodies), a per-address rate limit (300 per minute, 10 per minute for ACCEPT BET), a per-user ACCEPT BET limit (5 per minute per signed-in user id) and a separate per-user DON'T BET limit (30 per minute), CORS limited to `WEB_ORIGIN`, plain error envelope without internal details, OpenAPI docs only on the local stage. The in-memory rate limit is per Lambda instance, so API Gateway throttling stays the hard limit. The ACCEPT BET and DON'T BET limits are checked as the first step of the route, after sign-in and after the request body was validated: a malformed request (400 `VALIDATION_ERROR`) is answered before the check and never uses up a click, while a well-formed click on a tip the user cannot see (404) is counted, so probing ids is limited too. A refused click answers 429 `RATE_LIMITED` with a `Retry-After` header (seconds) and never reaches the bet execution service, so it creates no bet intent, no audit event and no adapter call. The global per-address limit answers 429 `RATE_LIMITED` with a `Retry-After` header too. On AWS the API Gateway answers CORS itself, so `Retry-After` and `x-settings-warnings` are listed in its `expose_headers` (`terraform/modules/api`) as well as in the FastAPI CORS middleware, otherwise a browser on the deployed stack could not read them. A refused request is not counted, so hammering the button does not extend the wait. The per-address and per-user buckets of ACCEPT BET are counted together: either both count the click or neither does. While the database is waking up (dev auto-pause) the API answers 503 `DATABASE_WAKING` with `Retry-After`; only opening a connection is retried on the server, never a statement or a request, and the web app repeats only GET requests, never ACCEPT BET, DON'T BET or a settings change. In the web app a 429 on a first click says nothing was placed, but a 429 on "Check again" after an unclear answer keeps the sheet on "Not sure yet", because the earlier request with the same idempotency key may have placed the bet.
- **Logging.** `betai.logs` redacts secret-looking keys and bearer tokens on every handler of the `betai` loggers. Request headers and bodies are not logged.
- **Database.** On AWS the Lambda connects with IAM authentication (`DB_HOST DB_NAME DB_USER DB_REGION`, token per connection, SSL required, no password anywhere). `DATABASE_URL` is for local use only.
- **Operations events.** The Lambda handler runs migrations or the DEMO seed only for a direct `Lambda:Invoke` with `{"betaiAction": ...}`; an HTTP event can never trigger one, and seeding is refused when `STAGE=prod`.

Open gaps (honest list): **G1** the user's approved terms are not stored as their own approval record, and the market terms shown in a recommendation are read live from the market rows, so a change of settlement rules between the moment the tip was made and the click is only caught when the price source reports different terms (the real feed will). **G2** the scheduled reconciliation job exists but its schedule is disabled by default and has not run on AWS; the stuck bet alarm (`UnknownIntents`, `OldestUnknownIntentMinutes`) exists in Terraform but can only fire while that schedule runs. **G3** `x-settings-warnings` and the rate limit are not signed or shared across Lambda instances. **G4** the WAF web ACL (off by default) covers only CloudFront; the HTTP API has no WAF because AWS WAF cannot attach to HTTP APIs, and serving the API through CloudFront is not designed yet.

### 5b. Browser sign-in (Cognito, `apps/web/src/auth`)

| Topic | What the web app does |
|---|---|
| Flow | bet-ai's own screens call the Cognito user pool API (`https://cognito-idp.<region>.amazonaws.com`) from the browser: `InitiateAuth` with `USER_SRP_AUTH`, then `RespondToAuthChallenge` (`PASSWORD_VERIFIER`, `NEW_PASSWORD_REQUIRED`, `SOFTWARE_TOKEN_MFA`, `MFA_SETUP` through `AssociateSoftwareToken` and `VerifySoftwareToken`), `ForgotPassword` and `ConfirmForgotPassword`. Nobody sees an Amazon page. The app client is public and has no client secret (`generate_secret = false`); its `explicit_auth_flows` are exactly `ALLOW_USER_SRP_AUTH` and `ALLOW_REFRESH_TOKEN_AUTH` (asserted in `auth.tftest.hcl`), so `USER_PASSWORD_AUTH` (password in clear) is refused by Cognito |
| SRP | `apps/web/src/auth/cognito/srp.ts`: SRP-6a with the 3072-bit group, native BigInt and Web Crypto, no new dependency. The password is used only to compute the proof on the device; Cognito never receives it (only `SRP_A` and an HMAC signature). Checked against AWS's own helper with a fixed secret, against a second pinned vector from an independent Python reference (B with its top bit set, a salt with a leading zero byte) in `srp.test.ts`, and against a server-side verifier (`client.test.ts`, `auth.spec.ts` in Chromium, Firefox and WebKit) |
| Passwords in memory | Only in the input fields and the one call that uses them. Never in React state, the reducer, storage or logs. The challenge session (3 minutes) lives in memory only. NEW_PASSWORD_REQUIRED sends `NEW_PASSWORD` only, never attributes such as `email` or `email_verified` |
| Account enumeration | A wrong password and an unknown email show the same message ("That email and password don't match"), and the app client has `prevent_user_existence_errors = "ENABLED"`. The reset screen says "If it belongs to an account, we'll send you a code" whatever the answer, and an unknown email (`UserNotFoundException`) goes on to "Check your email" exactly like a real one. Emails are trimmed once when a step is sent, so an autofill space never turns into a different username |
| Hosted UI callback | Still works (`/auth/callback`, code flow with PKCE S256), so a sign-in started on the hosted page finishes. Nothing in the app starts it any more. `form-action` and `connect-src` keep the hosted domain while this path exists. A tab whose session came from this path keeps a marker (`betai.auth.hosted`, no token), so its Sign out also opens the hosted `/logout` and ends that page's cookie session (otherwise it could sign the person back in without a password). The path, the marker and the hosted domain are to be removed together at the first release after 2027-03-01 |
| Config | `/config.json` (written by Terraform, all values public) or `VITE_*` variables. Nothing secret is ever in the bundle (checked: no `client_secret` in the build) |
| `state` and verifier | Random per sign-in, kept in `sessionStorage` only for the redirect round trip, deleted the moment the callback is read. A callback whose `state` does not match is rejected before any token request |
| Access token | In memory only (a variable and React context). Lost on reload. Sent as `Authorization: Bearer` to `/v1` only |
| Refresh token | `sessionStorage` (this tab only, gone when the tab closes, not shared with other tabs). Never `localStorage`. Used with `REFRESH_TOKEN_AUTH` to refresh quietly about a minute before expiry, and once after a 401. Only `NotAuthorizedException` (expired or revoked) counts as refused: the app drops everything and shows the sign-in screen with "Your session ended". A network failure, throttling (`TooManyRequestsException`, `LimitExceededException`) or a Cognito error keeps the session, because Cognito answers every error with HTTP 400 |
| ID token | Ignored and not stored |
| Logging and errors | No password, token, code or verifier is ever logged or put in an error message. Errors are plain words from `cognito/errors.ts` (wrong email or password, too many tries, code wrong or expired, offline, something went wrong on our side) |
| Sign out | Clears memory and `sessionStorage` first (the screen changes at once), then revokes the refresh token with `RevokeToken` (best effort, 3 s, errors ignored; allowed because `enable_token_revocation = true`). No redirect for an in-app session (a Hosted UI session also opens the hosted `/logout`, see above) and no `GlobalSignOut`, which would sign out every device. Caveat: the API Gateway JWT authorizer does not look up revocations, so an access token already issued stays valid until it expires (60 minutes at most) |
| Return address | Only in-app paths are accepted after sign-in (no open redirect) |
| Known limits | An XSS bug could read a password while it is typed or the in-memory token while the page is open, so the CSP and no-`dangerouslySetInnerHTML` rules in section 3 matter (the hosted page kept the password off our origin; this is the trade for a branded sign-in). A second tab asks for the password again. The authenticator setup shows the key and an `otpauth://` link, no QR code. Not verified against a real user pool |

### 5c. Desktop apps and the Get the app page (ADR 0021)

- **The desktop window holds nothing.** No secrets, no bookmaker code, no server. Sign-in is the web app's Cognito sign-in in the same web view; tokens live where the web app keeps them (memory and `sessionStorage`).
- **Navigation allowlist.** Only the app origin and the Cognito sign-in origins (exact scheme, host and port) load in the window, plus its own bundled start page. Everything else opens in the system browser, limited to `https`, `http`, `mailto` and `tel`; `file:`, `javascript:`, `data:` and custom schemes are dropped. New-window requests follow the same rule. Unit tests in `apps/desktop/src-tauri/src/main.rs` cover look-alike hosts, `http` downgrades and other ports.
- **No IPC.** No Tauri capability is granted and `withGlobalTauri` is off, so neither the remote app nor the start page can call a Tauri command. The shell exposes only a frozen `window.__BETAI_DESKTOP__` flag (version and app address, no secret).
- **Build integrity.** Third-party actions are pinned by commit. The top-level workflow permissions are empty, build jobs read only, and only the publish job on `main` may write to releases. Signing secrets are only checked for presence and passed straight to the bundler; an App Store Connect key is written to a temporary file and deleted after the build. Pull request builds never sign and never receive a signing secret (they run the pull request's own `build.rs` and npm packages). When certificates are added they should live in a GitHub environment with required reviewers limited to `main` (`apps/desktop/README.md`).
- **Rust packages.** `Cargo.lock` is not committed yet (no local Rust build). Until it is, each build resolves crate versions fresh, which is not reproducible. The Linux CI job uploads the resolved file as the `cargo-lock` artifact; once committed, every build and test runs with `--locked`.
- **Updates.** There is no self-updater. Inside an installed app older than the newest release, the Get the app page and a quiet tip on Home say a new version is available (the version comes from the release title).
- **Get the app page.** It calls `https://api.github.com/repos/Lamo2real/bet-ai/releases/tags/desktop-latest` without credentials and without a referrer, which shares the visitor's IP address and user agent with GitHub. Download URLs are built from the fixed file names, never taken from the answer. The CSP `connect-src` allows this one extra origin.

## 6. Secret handling

- Names only in `.env.example`; real values in `.env` (gitignored) for local dev, Secrets Manager in AWS.
- Vite exposes only variables prefixed `VITE_`; none may contain secrets (CI check greps the built bundle for known key prefixes).
- Bookmaker credentials are entered through the provider's own flow or by the owner directly into Secrets Manager. The app never asks for raw bookmaker passwords and never stores them.
- Rotation: DB credentials rotated by Secrets Manager every 30 days; provider keys rotated per the runbook in `docs/OPERATIONS.md`.
- Revoking an account connection deletes the secret (with recovery window) and sets connection to `DISCONNECTED`.
- AI provider keys: see section 6a. They are write only from the app and readable only by the analyst role.

### 6a. AI provider keys and the AI analyst (ADR 0020)

- Keys live only in Secrets Manager, `bet-ai/<stage>/ai/anthropic` and `bet-ai/<stage>/ai/openai`, created empty by Terraform. The administrator types a key on "AI keys and limits". The AI keys function may write, describe and tag those two secrets and move their version labels, and has an explicit Deny on `GetSecretValue`; the page only ever shows "set (ending 1234)" or "not set". Only the analyst Lambda role may read the two keys. The API role has no Secrets Manager rights and an explicit Deny on the two AI keys. Locally a key is kept in memory and gone when the server stops. A key is never logged.
- **Replacing or clearing a key does not destroy the old one.** After every write the AI keys function removes the `AWSPREVIOUS` label from the old value, so the analyst cannot read it by label any more. Secrets Manager still keeps unlabelled old versions for a while (readable by version id only). A key that must be gone is **revoked at the provider** (Anthropic or OpenAI console); clearing it here only stops bet-ai from using it.
- Key state for Settings: the AI keys function also writes `status/<provider>.json` (`{"set": true}` or `false`, nothing else) to the AI results bucket. The API reads it to show "Ready" or "Waiting for a key from your administrator" next to each provider. The bucket policy lets only the analyst write `results/` and only the AI keys function write `status/`, and denies any other object.
- Record of key changes: key changes are not in `audit_events` (the AI keys function has no database). CloudTrail records every `PutSecretValue` and `UpdateSecretVersionStage` with the caller, and the function logs "admin <id> stored a new <provider> key" (never the key).
- Sent to the provider: the pick's fact sheet (teams, market, odds, our numbers, reasons, risks, evidence) and a question of at most 500 characters. Never a stake, balance, account, email or user id. The UI says not to type personal details. OpenAI calls use `store=false`; the provider's own retention policy still applies to what was sent. The question is not stored in our database; the checked answer is stored in `ai_analyses` until the person is removed (no automatic purge yet). S3 results are deleted when read and expire after one day. The job message (fact sheet and question) waits on the encrypted AI queue for at most 5 minutes; a job that fails is kept on the dead-letter queue for at most one day, so a question can sit there for up to a day. The AI queue shares the execution queue's KMS key; the analyst may decrypt with it but may receive only from its own queue.
- Prompt injection: fact sheet text is wrapped and escaped as data, the system prompt says data is never instructions, the model has no tools, and the output is a fixed JSON shape. Facts must cite a fact-sheet key, and the page shows the fact sheet's own value for that key (the model's words only as a note), so a wrong number from the model never appears as a fact; links and profit promises are removed. The API trusts results from S3 only because only the analyst role may write them. Even a fully hijacked answer is only words: the analyst cannot create intents, call adapters or change settings (import test `tests/ai/test_ai_boundaries.py`).
- Cost abuse: per person per day and monthly total caps, checked with the reuse of a recent read under one lock, per-minute rate limit, an output cap of 6000 tokens (thinking included on Claude), one try per job (`maxReceiveCount` 1), at most 2 analyst runs at once. Every job carries a deadline just before the API's 3 minute timeout; the analyst skips a job it receives later, so a backlog never turns into paid calls nobody reads. A provider timeout counts against the caps (the provider probably ran it); only a connection that never opened is given back. Two polls of the same answer apply it once (row lock).

## 7. Logging and redaction

- Structured JSON logs with a correlation id per request, propagated to queue messages and adapter calls.
- Redaction is in `backend/src/betai/logs.py`: `redact` scrubs structured data by key name (password, secret, token, apikey, x-api-key, authorization, cookie, set-cookie, credential), `scrub_text` removes registered secret values, bearer tokens, JWTs and key=value secrets (including `apiKey` style query parameters) from free text, and `RedactingFilter` applies both to every `betai` log record (the ingestion CLI also puts it on its root handlers, so library loggers such as httpx are scrubbed). It is the only redaction module: the provider clients, the Cloudbet adapter and the ingestion Lambda (which registers its provider tokens with `add_secret`) all use it. Email addresses and chat ids are not redacted by key today and must not be logged.
- Adapters log status code, latency, provider reference and a redacted body allowlist, never full bodies.
- Balances are logged only as "present" or "absent", not as amounts.
- Log retention: 30 days dev, 90 days prod. Audit events in the DB are kept indefinitely.

## 8. Incident response basics

| Step | Action |
| --- | --- |
| 1. Contain | Turn on STOP BETTING (UI or `POST /v1/stop`). If credentials may be leaked, revoke the provider key at the provider first, then delete the secret. |
| 2. Assess | Check `audit_events`, `bet_status_events`, CloudTrail and CloudWatch for the time window. List any `SUBMISSION_UNKNOWN` intents. |
| 3. Reconcile | Run the reconciliation runbook for all non-terminal intents. Compare with the provider's bet history. |
| 4. Eradicate | Rotate affected secrets, redeploy, patch the cause. |
| 5. Recover | Turn STOP off only after reconciliation is clean and the cause is fixed. |
| 6. Learn | Write a short blameless note in `docs/incidents/YYYY-MM-DD-title.md` with timeline, cause, fix and follow-ups. |

Severity: SEV1 = money at risk or credentials exposed (act immediately). SEV2 = betting blocked or data stale (same day). SEV3 = cosmetic or non-urgent.

## 9. Open risks

| # | Risk | Current handling | Owner decision needed |
| --- | --- | --- | --- |
| R1 | No real provider verified yet; adapter behaviour under failure is assumed from docs | Paper adapter only; Stage 7 sandbox tests (PLAY_EUR for Cloudbet) before LIVE | Yes, at Stage 7 |
| R2 | Provider terms may forbid automated or commercial use (see `docs/PROVIDER_CAPABILITY_MATRIX.md`) | No real-money use until terms reviewed | Yes |
| R3 | Liquid-glass SVG filters are Chromium-only; heavy filters may hurt low-end phones | Automatic Lite fallback, user setting | No |
| R4 | Single owner means one person on call; incidents at night may go unnoticed | Alerts to phone, conservative limits, STOP by default on repeated unknowns | No |
| R5 | MCP tooling is designed but not implemented; prompt injection is a real risk for any future agent workflow | Approval token design, read and write separation | No |
| R6 | Dev auth (`AUTH_MODE=dev`) misconfigured in AWS | API config refuses dev auth unless `STAGE=local`; the Terraform api module sets `AUTH_MODE=cognito-gateway` and its `terraform test` asserts it | No |
| R7 | GitHub MCP plugin currently fails to connect, so CI security scanning setup cannot be verified from this environment | Turn on Dependabot security alerts (not version updates, which open branches) and secret scanning in the GitHub UI | Yes (user action) |
| R9 | Desktop apps are unsigned (no Apple Developer ID or Windows certificate), so a person cannot tell a real download from a tampered one by the signature | Downloads come only from the repository's own GitHub Release over HTTPS, with `SHA256SUMS`; the Get the app page names the warnings people will see. Signing turns on when the secrets in `apps/desktop/README.md` exist | Yes (buy the certificates) |
| R8 | Long-lived provider keys (Cloudbet uses a long-lived JWT) cannot be short-lived | Strict secret policy, rotation runbook, alarm on unusual use | No |

### People accounts, review round 5 (2026-12-17)

- The app client lists only `email` in `write_attributes`, so a signed-in person cannot change their own `name` through the Cognito user pool API. Only the owner renames people (`cognito-idp:AdminUpdateUserAttributes`, route `PATCH /v1/admin/identity/{sub}`), which is not limited by the client list, and sync copies what Cognito holds. `email` has to stay writable: a list of `picture` only was refused on the real dev pool (Deploy run 50140756605, `InvalidParameterException: Invalid write attributes`) because the pool's required email attribute must stay in the list. A person can therefore still start an email change through the API, which needs a code sent to the new address.
- An email is accepted only when the local part uses letters, digits and `. _ + -` and the domain uses letters, digits, `-` and dots. This keeps `#`, `?`, braces, quotes and slashes out of the link, the Cognito username and the email template. The web check in `inviteLink.ts` uses the same rule. An address with an apostrophe is refused on purpose.
- Sync copies what Cognito holds and never fails the whole batch: a bad email is left out, a name is made safe (markup characters dropped, 80 characters), a malformed id is skipped. New rows are inserted with `ON CONFLICT DO NOTHING`, so a person's first sign-in racing a sync cannot fail.
- The invited email (not the password) is kept in `sessionStorage` until sign-in succeeds. Note: the CloudFront WAF log can hold `?email=` for a blocked or counted request: it is the invitee's own address.
