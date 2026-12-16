# Operations

Status: the AWS `dev` stage is deployed (eu-north-1, since 2026-12-15), so the AWS runbooks below apply to `dev`; `test` and `prod` are not deployed. **None of the AWS runbooks has been exercised on AWS yet**, beyond the first database setup in `docs/DEPLOYMENT.md` section 6 step 2 (users, grants, migrate and seed, by hand). Runbooks marked *local* work today against the embedded local PostgreSQL and DEMO data. Last updated 2026-12-16.

**Alarms reach nobody until the owner sets `ALARM_EMAIL`.** The SNS topic `bet-ai-<stage>-alarms` and the monthly budget only get an email subscriber when the repository variable `ALARM_EMAIL` is set (`deploy.yml` passes it as `TF_VAR_alarm_email` to the plan and the apply). As of 2026-12-16 it is not set. After setting it, the next deploy creates the subscription, and AWS sends a confirmation email that the owner must click before any alarm arrives. **On dev the execution DLQ alarm (`bet-ai-dev-execution-dlq-depth`) is the only signal for a failed queued paper bet:** the stuck-bet alarm (`bet-ai-dev-stuck-bet`) stays INSUFFICIENT_DATA while the reconcile schedule is off (`reconcile_schedule_enabled = false`, the default), because its metric only comes from reconcile run log lines.

bet-ai is run by one person. Everything here assumes a single owner who is also the on-call engineer. The first move in any doubt is always the same: **turn on STOP BETTING**. It is safe, reversible and blocks every new submission.

## 1. Monitoring signals

| Signal | Source | Alarm threshold (proposed) | Severity | Runbook |
| --- | --- | --- | --- | --- |
| Feed freshness (lineups, odds) | `HealthReport.feeds[].lastUpdateUtc`, CloudWatch custom metric `FeedAgeSeconds` | odds older than 5 min within 3 h of kick-off; lineups older than 15 min within 1 h of kick-off | SEV2 | 2.1, 2.2 |
| Ingestion failures | Lambda errors, SQS DLQ depth | DLQ depth above 0 for 5 min | SEV2 | 2.1 |
| `SUBMISSION_UNKNOWN` intents | Reconcile job log metrics `UnknownIntents` and `OldestUnknownIntentMinutes` (namespace `bet-ai/<stage>/reconcile`), alarm `bet-ai-<stage>-stuck-bet` (built) | oldest unclear bet older than 30 min (`stuck_bet_alarm_minutes`) | SEV1 (LIVE), SEV3 (PAPER) | 2.3 |
| `SUBMISSION_PENDING` age | DB metric (designed) | older than 60 s | SEV2 | 2.3, 2.3a |
| Execution queue DLQ | SQS DLQ depth of `bet-ai-<stage>-execution-dlq` (alarm built) | depth above 0 | SEV2 | 2.3a |
| API 5xx rate | API Gateway metrics | above 2% over 5 min | SEV2 | Check logs, redeploy last good version |
| `/accept` error rate | API Gateway and Lambda metrics (5xx on the accept route) | any 5xx | SEV1 (LIVE) | 2.3, 2.4 |
| Global stop toggled | `audit_events` | every change notifies the owner | info | 2.4 |
| Risk limit hit | `RISK_LIMIT` notification | every hit | info | none |
| AWS cost | AWS Budgets | 50%, 80%, 100% of monthly budget (proposed USD 50 for dev, needs approval) | SEV3, SEV2 at 100% | 2.7 |
| Secret access | CloudTrail `GetSecretValue` by unexpected principal | any | SEV1 | 2.5 |
| DB storage and CPU | RDS metrics | storage above 80%, CPU above 80% for 15 min | SEV3 | scale or clean up |
| Auth anomalies | Cognito sign-in failures | more than 10 failures in 10 min | SEV2 | check, reset password, revoke sessions |

Dashboard: one CloudWatch dashboard `bet-ai-<stage>` with the signals above. In-app: the System Health page (`/v1/system/health`).

## 2. Runbooks

Each runbook: **symptom, check, act, verify, follow up.** Commands assume the repo root and, for AWS, an authenticated CLI session for the right stage.

### 2.1 Feed failure (football data or odds feed down)

- **Symptom:** `FEED_FAILURE` notification; System Health shows a feed as DOWN; DLQ depth above 0.
- **Check:**
  1. System Health page: which feed, since when.
  2. CloudWatch logs for the ingestion worker: HTTP status (401/403 = key problem, 429 = rate limit, 5xx = provider outage).
  3. Provider status page (if any) and remaining quota.
- **Act:**
  1. New picks depending on the feed are automatically downgraded or blocked by freshness checks. Confirm in the inbox that affected picks show a stale warning or INSUFFICIENT DATA.
  2. 401/403: rotate or re-enter the key (runbook 2.5).
  3. 429: lower the polling rate in config, wait for the window to reset.
  4. 5xx: wait; the worker backs off automatically. Do not hammer the provider.
  5. After the cause is fixed, redrive the DLQ: `aws sqs start-message-move-task --source-arn <dlq-arn>`.
- **Verify:** feed shows OK and `lastUpdateUtc` moves; DLQ empty.
- **Follow up:** note outage length; if frequent, consider a backup provider.
- **Local:** DEMO data has no feeds; System Health shows NOT_CONFIGURED. That is expected.

### 2.2 Stale odds

- **Symptom:** picks show "Price checked 20 min ago" warning; `ODDS_MOVED` storms or none at all near kick-off.
- **Check:** odds feed status (2.1); compare `freshness.oddsCheckedAtUtc` with now; check the scheduler (EventBridge rule enabled).
- **Act:**
  1. Stale odds must never be used for a decision. ACCEPT BET re-fetches odds (step 4 of the accept flow); if the re-fetch fails the API returns `BLOCKED` with code `MARKET_UNAVAILABLE`. Confirm this is happening.
  2. If the scheduler is disabled, re-enable the EventBridge rule.
  3. If one bookmaker is stale, temporarily remove it from `picks.bookmakers` in Settings.
- **Verify:** fresh snapshots arriving; warnings clear.

### 2.3 SUBMISSION_UNKNOWN reconciliation

- **Symptom:** bet shows "We are not sure the bet went through"; alarm `bet-ai-<stage>-stuck-bet` (a bet has been unclear for more than 30 minutes).
- **When the stuck bet alarm fires:**
  1. Turn on STOP BETTING if anything about the bet is surprising. The tip is already blocked, so this is about other bets.
  2. In CloudWatch Logs for `/aws/lambda/bet-ai-<stage>-reconcile`, find the latest `stuck bet check` line: `unknownIntents` says how many bets are unclear and `oldestUnknownMinutes` how long the oldest has been. The line holds counts only; find the intents themselves in Bet History > "Checking" (or `select id, created_at from bet_intents where state = 'SUBMISSION_UNKNOWN' order by created_at`).
  3. Check the latest `reconciliation run finished` line: `errors` above 0 means the job could not ask (fix the cause first, step 2 of Act below); `stillUnknown` means the bookmaker gave no clear answer (steps 3 onwards).
  4. Work through Act below. The alarm goes back to OK by itself once a run's line shows no bet unclear for longer than the threshold and no line above it is left in the last 15 minutes (the alarm looks at 3 periods of 5 minutes and fires on any one). OK means a run actually counted the unclear bets: a run that fails, times out or cannot reach the database writes no line, and a missing line keeps the alarm in its last state (`treat_missing_data = "missing"`). A `stuck bet check skipped` warning means the count could not be read; treat the bet as still unclear. Always confirm in Bet History before closing the incident.
  5. If the alarm never shows data after the schedule is enabled, check that the `stuck bet check` lines carry the `betaiMetric`, `unknownIntents` and `oldestUnknownMinutes` fields as top-level JSON keys (Lambda JSON log format) and that the metric filters `bet-ai-<stage>-unknown-intents` and `bet-ai-<stage>-oldest-unknown-minutes` exist.
- **Rule:** never re-submit. Never place the same bet manually on the bookmaker site until reconciliation finishes.
- **Check:**
  1. Bet History > filter "Checking": note intent id, provider, reference id (intent id is used as the provider reference where supported).
  2. Execution logs for the correlation id: was the request sent? what came back?
- **Act:**
  1. The reconciliation job (`bet-ai-<stage>-reconcile`, handler `betai.services.reconcile_job.handler`) runs every 5 minutes once the owner has enabled its schedule (`reconcile_schedule_enabled = true`; it is created DISABLED). Wait up to 3 cycles. It only asks for the status, never submits, and leaves an intent with an unclear answer as it is. Its log line `reconciliation run finished` shows counts only (`lookedAt`, `accepted`, `rejected`, `failed`, `stillUnknown`, `waiting`, `errors`). To run it once by hand: `aws lambda invoke --function-name bet-ai-<stage>-reconcile --payload '{"job":"reconcile"}' --cli-binary-format raw-in-base64-out out.json` (safe to repeat, safe while the schedule runs).
  2. If the run failed (`errors` above 0, Lambda errors alarm), the failed intents are unchanged and still block resubmission. Read the log for the error class, fix the cause, run it again.
  3. If still unknown, look up the bet on the provider by reference id (for Cloudbet, `GET /pub/v4/bets` filtered by `referenceId`; reference ids are only guaranteed for one day, so act the same day).
  4. Found and accepted: the job (or a manual admin action, audited) moves the intent to `BOOKMAKER_ACCEPTED` with the provider bet id and accepted odds.
  5. Found and rejected: `BOOKMAKER_REJECTED` with the reason.
  6. Not found after the provider confirms no record: `FAILED` ("The bookmaker confirmed there is no such bet").
  7. If the provider cannot be reached: keep STOP BETTING on until it can.
- **Verify:** no non-terminal intents older than 2 min; Overview exposure matches the provider balance view.
- **NOT_FOUND is not always proof:** the job applies `FAILED` only when the adapter declares `not_found_is_definitive = True`. Otherwise NOT_FOUND counts as unclear, the intent stays `SUBMISSION_UNKNOWN` and keeps blocking the tip (step 3 onwards applies).
- **Paper mode:** the paper adapter keeps its simulated bets in the memory of the process that placed them, so the job (a separate process) cannot know whether a paper bet exists. A stuck paper intent stays `SUBMISSION_UNKNOWN`, is counted in `stillUnknown` on every run and keeps blocking its tip. Check the API logs and audit trail for that intent and resolve it by hand (audited); the tip also stops mattering once it expires at kickoff.
- **Late answers:** a submit answer that arrives after the job decided is recorded as a `BET_LATE_ANSWER` audit event and does not change the decision. If it says the bookmaker took a bet the job had closed as `FAILED` or `BOOKMAKER_REJECTED`, the service writes `BET_LATE_ACCEPT_CONFLICT`, logs an error ("manual review needed"), notifies the user and blocks the tip for any new ACCEPT BET. Check the bet with the bookmaker the same day and record the outcome by hand; until then exposure and daily loss limits do not count that bet.
- **Fairness:** each run checks at most `RECONCILE_BATCH_LIMIT` intents, least recently checked first, so permanently unclear intents never starve newer ones.

### 2.3a Queued paper bet stuck in SUBMISSION_PENDING, execution DLQ (ADR 0018)

On AWS the API hands an accepted paper bet to the execution queue (`EXECUTION_HANDOFF=queue`, message `{"intentId": "<id>"}` only) and the execution Lambda `bet-ai-<stage>-execution` (handler `betai.execution.lambda_handler.handler`) places it. The column `bet_intents.submit_claimed_at` says whether a submit may have started: it is set, and committed, before the adapter is called.

- **Symptom:** a bet stays "Sending" in My bets (Waiting tab) for more than a minute; the execution DLQ alarm fires (DLQ depth above 0); the tip says "We are still checking whether your earlier bet on this tip went through".
- **Rule:** never send a message for an intent by hand and never redrive blindly before reading this. A redrive is safe for the money (the worker only acts on an unclaimed SUBMISSION_PENDING intent younger than 2 minutes and never submits twice), but an old message is refused and closes the bet as not placed.
- **Check:**
  1. `select id, state, submit_claimed_at, updated_at from bet_intents where state = 'SUBMISSION_PENDING' order by updated_at;`
  2. In `/aws/lambda/bet-ai-<stage>-execution`, read the `bet execution run finished` and `sent to the dead-letter queue` lines. They hold codes and counts only: `MALFORMED` (body is not `{"intentId": ...}`, possibly forged: keep it, inspect it, tell the owner), `UNKNOWN_INTENT` (no such intent: same), `ERROR_<Class>` (database or code problem; fix it first), `NOT_PENDING` or `ALREADY_CLAIMED` (a duplicate, nothing done, audit event `BET_QUEUE_MESSAGE_IGNORED`), a refusal code such as `GLOBAL_STOP`, `QUEUE_TOO_LATE`, `TERMS_CHANGED`, `TIP_CLOSED` or `LIVE_DISABLED` (the bet was closed as FAILED, nothing placed), or `SUBMITTED`.
  3. API logs: "a paper bet could not be handed to the execution queue" means the send failed; that intent is already FAILED (nothing placed) unless the worker had claimed it.
- **Act:**
  1. `submit_claimed_at` is NULL and the intent is older than 2 minutes: nothing was ever sent. Run the reconciliation job once (section 2.3, Act step 1). It takes the claim and closes the intent as FAILED with "never sent", which frees the stake and lets the user accept again.
  2. `submit_claimed_at` is set: a submit may have happened. Reconciliation moves it to SUBMISSION_UNKNOWN; follow section 2.3 (for paper, resolve by hand).
  3. DLQ messages: after the cause is fixed, either delete them (the intents were handled by steps 1 and 2) or redrive them; a redriven message for an intent that already moved on is ignored.
- **Verify:** no SUBMISSION_PENDING intent older than 2 minutes; DLQ empty; Overview exposure matches the open bets.

### 2.4 Global stop

- **Turn on:** STOP BETTING switch (2 taps from anywhere) or `curl -X POST -H "Authorization: Bearer <token>" -d '{"stopped":true}' <api>/v1/stop`.
- **What happens:** new ACCEPT BET requests return `BLOCKED` code `GLOBAL_STOP`; queued and retried messages fail safely with reason "Stopped by STOP BETTING"; intents already sent to a bookmaker continue through reconciliation (they are not cancelled).
- **When to use:** any SEV1, unexplained bets, unknown submissions you cannot reconcile, feed chaos near kick-off, travelling, or just "not now".
- **Turn off:** only after all intents are terminal and the cause is understood. The UI asks for confirmation.
- **Verify:** banner visible on every page; `Overview.globalStop` true; audit event recorded.

### 2.5 Rotating secrets

- **Bookmaker key:**
  1. STOP BETTING on.
  2. Generate a new key at the provider (owner does this in the provider's own UI).
  3. `aws secretsmanager put-secret-value --secret-id bet-ai/<stage>/bookmaker/<provider> --secret-string file://new.json` from a secure shell; delete `new.json` immediately.
  4. Revoke the old key at the provider.
  5. Trigger a balance read (Accounts > Reconnect) to verify.
  6. STOP BETTING off.
- **Feed keys:** same flow without the stop.
- **DB credentials:** Secrets Manager rotation (`aws secretsmanager rotate-secret --secret-id bet-ai/<stage>/db`); Lambdas read the secret on cold start and retry once on auth failure.
- **Cognito:** to log out everywhere, `aws cognito-idp admin-user-global-sign-out`.
- **Suspected leak:** treat as SEV1, follow `docs/SECURITY.md` section 8.

### 2.6 Restoring a DB backup

- **AWS:**
  1. STOP BETTING on.
  2. Pick the restore time (before the incident). Aurora restores a cluster, not an instance: `aws rds restore-db-cluster-to-point-in-time --source-db-cluster-identifier bet-ai-<stage> --db-cluster-identifier bet-ai-<stage>-restore --restore-to-time <UTC>`, then add a `db.serverless` instance to it. If the cluster was deleted or replaced, restore from the final snapshot `bet-ai-<stage>-final` (taken in every stage since 2026-12-16) or from the retained automated backups. Never exercised on AWS. The snapshot name is fixed, so a second delete or replacement of the same stage fails in RDS with `DBClusterSnapshotAlreadyExists` until the old `bet-ai-<stage>-final` snapshot is copied to a new name and then deleted (by the owner, in the console or the CLI). Do this before any planned rebuild of dev.
  3. Validate the restored instance (row counts, latest `audit_events`).
  4. Point the stack at the restored instance (Terraform variable or secret update in `terraform/envs/<stage>`), plan, review and apply.
  5. Reconcile every intent that changed after the restore time against the provider (2.3). The provider is the source of truth for bets placed after the restore point.
  6. STOP BETTING off.
- **Local:** the embedded PostgreSQL data lives in `backend/.data/postgres` (git ignored). Stop the API (`python scripts/dev_db.py stop` from `backend/`), copy the folder to back up, replace it to restore. `python scripts/dev_db.py reset` deletes all local data and migrates a fresh database; restarting the API with `STAGE=local` then re-seeds DEMO data.
- **Test the restore** once per stage before LIVE mode (Stage 7 exit criterion).

### 2.7 Cost alarm

- **Symptom:** AWS Budgets email at 50%, 80% or 100%.
- **Check:** Cost Explorer by service for the last 7 days. Usual suspects: RDS instance size, NAT gateway hours, CloudWatch log volume, Lambda invocations from a runaway schedule.
- **Act:**
  1. Runaway schedule: disable the EventBridge rule.
  2. Logs: lower retention or log level.
  3. NAT: prefer VPC endpoints for AWS services.
  4. Disposable stage not needed: the owner destroys it from `terraform/envs/<stage>` (the database leaves the final snapshot `bet-ai-<stage>-final`; an older snapshot with that name must be renamed or deleted first, see 2.6).
- **Verify:** daily cost trend flattens next day.

### 2.8 Refreshing the dev DEMO data

- **Symptom:** on the deployed dev app, Picks and Home show nothing to review, or every pick says it ran out of time. DEMO tips expire 30 minutes after a build, and the made-up matches kick off within about three days of it.
- **Check:** the app shows the DEMO badge and the Picks page is empty or only has expired picks. A new Cognito user who signed in after the last seed has no practice wallet on the Accounts page.
- **Act:** invoke the dev API Lambda (never prod, where every seed form is refused) with `{"betaiAction": "seed", "refresh": true}`, for example `aws lambda invoke --function-name bet-ai-dev-api --cli-binary-format raw-in-base64-out --payload '{"betaiAction":"seed","refresh":true}' out.json`. For a user who has never signed in, add `"authSubject": "<cognito sub>"`. See `docs/DEPLOYMENT.md` section 6 step 2.4.
- **Verify:** `out.json` has `"ok": true` and `"skipped": false`; reload the app and the Picks page lists fresh DEMO tips and Accounts shows the paper wallet with EUR 500.00 practice money (less the made-up past paper bets).
- **If refused:** `"ok": false` means nothing was changed. The error says why: a bet intent still SUBMISSION_PENDING or SUBMISSION_UNKNOWN (reconcile it first, sections 2.3 and 2.3a), people clicked ACCEPT BET or DON'T BET since the last build (add `"reset": true` only if erasing that history is fine), or more than 2 users to build (see `docs/DEPLOYMENT.md` section 6 step 2.4).
- **Follow up:** a rebuild erases every user's bets, bet intents, decisions, tips, notifications and accounts, not only the seeded ones, and builds new DEMO ones for the ACTIVE users. Turned-off and removed people get nothing. If the Aurora cluster was paused, call `GET /v1/health` first (the first call after a pause can fail or take 13 to 15 s); invoke again if it timed out (a half-built world is detected and rebuilt).
- **Local:** restarting the API with `STAGE=local` rebuilds an out-of-date world on start-up; `python -m betai.seed.cli --reset` from `backend/` forces it.

## 3. On-call for one person

- **Alert routing:** CloudWatch alarm > SNS > email and push to the owner's phone. In-app notifications mirror SEV1 and SEV2.
- **Hours:** no formal rota. SEV1 alarms are loud; SEV2 and SEV3 are reviewed daily.
- **Safe defaults when unavailable:** keep limits conservative; consider turning STOP BETTING on before travel or sleep during match windows. The app keeps watching and recording picks for evaluation even while stopped.
- **Escalation:** there is no one else. If a SEV1 cannot be resolved, keep STOP on, revoke the provider key, and contact the provider's support with the reference ids.
- **Weekly 10-minute check:** System Health green, no DLQ messages, no non-terminal intents, budget on track, backups present, dependency alerts reviewed.
