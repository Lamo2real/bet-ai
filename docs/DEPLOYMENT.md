# Deployment

Infrastructure is Terraform in `terraform/` (see `docs/AWS_ARCHITECTURE.md`). **The `dev` stage is deployed** (eu-north-1, first deploy 2026-12-15, web `https://dg11cfk7semno.cloudfront.net`). Every push to `main` applies `dev` through `deploy.yml` with no manual approval, after the backend, web and Terraform checks pass and the plan passes the destroy guard (`docs/CICD.md`). `test` and `prod` are not deployed and have no apply role yet. Never run `terraform apply` or `destroy` by hand unless the owner asked for it.

## 1. What you need first

- An AWS account (one per stage is best) and permission to create IAM, VPC, RDS, Lambda, API Gateway, Cognito, S3, CloudFront, SQS, KMS, Scheduler, CloudWatch, SNS and Budgets resources. For the first apply use an administrator role.
- Terraform 1.11 or newer, AWS CLI v2, Node.js 22 (web build), Python 3.13 and `uv` (backend build).
- A `psql` client (for the one-time database user setup).
- A unique Cognito domain prefix per region.

Check what you have locally without AWS:

```powershell
terraform -version
powershell -File terraform/scripts/check.ps1
```

## 2. Credentials

Use short-lived credentials (IAM Identity Center), never long-lived keys, and never put them in files in this repository.

```powershell
aws configure sso
# SSO session name: bet-ai, region eu-north-1, pick the account and an admin role, profile name: bet-ai-dev
aws sso login --profile bet-ai-dev
$env:AWS_PROFILE = "bet-ai-dev"
aws sts get-caller-identity
```

## 3. Bootstrap (once per account and region)

Creates the encrypted, versioned state bucket (and an optional DynamoDB lock table). It uses local state.

```powershell
cd terraform/bootstrap
terraform init
terraform apply
terraform output -raw backend_hcl
```

Copy the printed content into `terraform/envs/<stage>/backend.hcl` (git-ignored; start from `backend.hcl.example`). The env roots lock state with the S3 native lockfile, so the DynamoDB table is only a fallback for older Terraform versions (`create_lock_table = false` skips it). Keep the bootstrap `terraform.tfstate` safe; it is small and only describes the bucket.

## 4. Build order

The order matters because Terraform never builds code.

1. **Backend zip.** From `backend/`: `uv run python scripts/build_lambda.py` produces `backend/dist/api.zip`. Without it Terraform deploys harmless placeholders.
2. **Web build.** From the repo root: `npm run build -w @bet-ai/web`.
3. **Terraform.** Plan and apply the stage (section 5).
4. **Upload the web build** to the site bucket (section 6).

## 5. Plan, then apply

```powershell
cd terraform/envs/dev
Copy-Item terraform.tfvars.example terraform.tfvars   # edit: cognito_domain_prefix, alarm_email
terraform init -backend-config=backend.hcl
terraform plan -out tfplan
# read the plan: it must create resources only, in your account
terraform apply tfplan
```

Useful variables: `cognito_domain_prefix` (must be unique), `alarm_email` (confirm the SNS email afterwards; the pipeline sets it from the repository variable `ALARM_EMAIL`), `admin_email` (the pipeline sets it from `ADMIN_EMAIL`), `monthly_budget_usd`, `nat_gateway_count`, `api_zip_path`, `web_domain_name` with `web_certificate_arn` (ACM certificate in us-east-1), `waf_enabled` (AWS WAF on CloudFront, off by default, section 6 step 9).

Run `test` and `prod` the same way from their folders. Prod: read the plan twice.

## 6. After the first apply

1. **Upload the web app and refresh the cache.**

   ```powershell
   $bucket = terraform output -raw site_bucket_name
   aws s3 sync ../../../apps/web/dist/assets "s3://$bucket/assets" --cache-control "public,max-age=31536000,immutable"
   aws s3 sync ../../../apps/web/dist "s3://$bucket" --delete --exclude "assets/*" --exclude config.json --exclude index.html --exclude version.json --exclude "favicon*" --exclude "apple-touch-icon*" --exclude "icons/*" --exclude manifest.webmanifest --cache-control "public,max-age=31536000,immutable"
   aws s3 sync ../../../apps/web/dist "s3://$bucket" --delete --exclude "*" --include "favicon*" --include "apple-touch-icon*" --include "icons/*" --cache-control "public,max-age=86400"
   aws s3 cp ../../../apps/web/dist/manifest.webmanifest "s3://$bucket/manifest.webmanifest" --cache-control "no-cache" --content-type "application/manifest+json"
   aws s3 cp ../../../apps/web/dist/index.html "s3://$bucket/index.html" --cache-control "no-cache"
   aws s3 cp ../../../apps/web/dist/version.json "s3://$bucket/version.json" --cache-control "no-cache" --content-type "application/json"
   aws cloudfront create-invalidation --distribution-id (terraform output -raw distribution_id) --paths "/*"
   ```

   `config.json` is written by Terraform (API URL and Cognito ids), so it is excluded from the sync. Hashed files under `assets/` never change, so they are cached for a year, and old ones are never deleted: a tab still on the previous build (before it sees the new id, or after the person picked Later) loads its pages lazily and must still find its own files. `index.html` and `version.json` are uploaded last with `Cache-Control: no-cache`, so browsers and CloudFront ask again on every load (CloudFront's managed CachingOptimized policy then keeps them at most its 1 second minimum). `version.json` holds the build id (a hash of the built files, so a deploy without web changes keeps it and nobody is prompted); an open app polls it every 5 minutes and offers "A new version is ready" with Update now and Later (`apps/web/src/app/update`). The favicon, the app icons and `manifest.webmanifest` (the installable desktop app, `apps/web/README.md`) keep fixed names, so the icons are cached for a day and the manifest is revalidated on every load with `Content-Type: application/manifest+json`. The CSP needs no change for them: `default-src 'self'` covers `manifest-src` and `img-src 'self'` covers the icons. The `deploy.yml` workflow uploads the same way.

2. **Create the database users** (IAM authentication). Read the admin secret value with the AWS CLI using the ARN from `terraform output db_admin_secret_arn`, connect once from a place that can reach the private database (for example a temporary Session Manager host in the VPC, or an AWS CloudShell VPC environment), and run:

   ```sql
   CREATE USER betai_app;       GRANT rds_iam TO betai_app;
   CREATE USER betai_execution; GRANT rds_iam TO betai_execution;
   ```

   Then run the Alembic migrations as the admin and grant privileges: the app user gets the table rights it needs, the execution user only what bet execution needs. The execution Lambda (queued paper bets, ADR 0018) and the reconciliation Lambda both log in as `betai_execution`. The worker rebuilds the full tip (`get_recommendation`) and the wallet, so it reads far more than the bet tables. The list below was taken from the SQL these two paths run in `tests/api/test_execution_queue.py` and `tests/api/test_reconcile_job.py` (2026-12-14); a table missing here makes the first queued bet fail with a permission error, which sends it to the DLQ (nothing placed, see `docs/OPERATIONS.md` 2.3a). Ids are text, so no sequence rights are needed.

   ```sql
   GRANT SELECT ON users, user_settings, bookmaker_accounts, data_providers, competitions, teams,
     players, fixtures, markets, market_selections, odds_snapshots, recommendations,
     recommendation_evidence, bet_intents, bet_status_events, bets, bet_closing_lines, settlements,
     account_balance_snapshots, notifications, audit_events TO betai_execution;
   GRANT UPDATE ON bet_intents, recommendations TO betai_execution;
   -- SELECT ... FOR SHARE on user_settings (the STOP BETTING lock) needs UPDATE on at least one column.
   GRANT UPDATE (updated_at) ON user_settings TO betai_execution;
   GRANT INSERT ON bets, bet_status_events, audit_events, notifications,
     account_balance_snapshots TO betai_execution;
   ```

   When a later change makes these paths read another table, add it here.

   **New tables need grants.** Since 2026-12-16 `deploy.yml` runs the migrations on every deploy (as `betai_app`, which owns the tables). No migration grants anything to `betai_execution`, and there are no `ALTER DEFAULT PRIVILEGES`. So a migration that adds a table the execution or reconcile path reads must come with the matching `GRANT` sent by hand (the RDS Data API steps below) before the first queued bet uses it, or that bet fails with a permission error and lands in the DLQ. Adding columns to a table that is already granted needs nothing.

   **How `dev` was set up (2026-12-15), without a host in the VPC.** The database has no public address, so the SQL was sent through the RDS Data API with the admin secret passed by ARN (the password was never read or printed):

   1. `aws rds enable-http-endpoint --resource-arn <cluster arn>` and wait until the cluster is `available`.
   2. For each statement: `aws rds-data execute-statement --resource-arn <cluster arn> --secret-arn <admin secret arn> --database betai --sql "<statement>"`. Statements used: the four `CREATE USER` and `GRANT rds_iam` lines above, `GRANT CONNECT ON DATABASE betai TO betai_app, betai_execution`, `GRANT USAGE, CREATE ON SCHEMA public TO betai_app`, `GRANT USAGE ON SCHEMA public TO betai_execution`.
   3. Migrate: invoke the API Lambda with `{"betaiAction": "migrate"}` (`aws lambda invoke --function-name bet-ai-dev-api --payload ...`). Since 2026-12-16 `deploy.yml` does this on every deploy, right after `terraform apply` and before the web app is published, and fails the deploy when the answer is not `"ok": true` (one retry for an Aurora resume). The migration runs as `betai_app`, so that user owns the tables and keeps `CREATE` on the schema. This is a trade-off for dev: the runtime login can change the schema. For prod, add a separate admin migrate function and give the runtime login data rights only. The ingestion tables (`ingestion_provenance`, `ingestion_feed_health`, `ingestion_dead_letters`) come from this migration too (revision 0011): the ingestion Lambda no longer creates tables, so migrate before its first run. A database where an older ingestion Lambda already made them keeps them unchanged.
   4. Send the execution grants above, then seed DEMO data with a direct invoke of the API Lambda. Every form is refused when `STAGE=prod`:
      - `{"betaiAction": "seed"}` builds the DEMO world for every existing ACTIVE user row with a real (Cognito) sign-in subject. DISABLED and REMOVED people are never served (docs/MULTITENANCY.md), and the local dev user is served only when `STAGE=local` (nobody can sign in as it on AWS). A user who has no DEMO data yet gets it; otherwise a complete world is left alone. With no such user yet the answer is `"skipped": true, "targetUsers": 0`.
      - `{"betaiAction": "seed", "authSubject": "<cognito sub>"}` builds it for that Cognito user. If the user row does not exist yet it is created with a new id, so the owner can be seeded before the first sign-in. A row that exists and is not ACTIVE is refused. The sub is the `sub` attribute of the user in the pool (`aws cognito-idp admin-get-user`, owner only).
      - Add `"refresh": true` to either form to rebuild a world that is out of date (no upcoming made-up match, or no open tip for the target users). Tips expire 30 minutes after a build and the made-up matches kick off 2 to 68 hours after it, so dev needs this regularly. `deploy.yml` sends `{"betaiAction": "seed", "refresh": true}` after each dev apply and the migrations, as a best-effort step: a refusal or failure only adds a warning to the run and the web app is still published; that refresh is refused (nothing erased) once people have clicked on dev, see below.
      - The answer is `{"ok": true, "action": "seed", "skipped": <bool>, "targetUsers": <n>}`. A rebuild serves the targets plus every ACTIVE user who already had DEMO data, never deletes user rows (the API caches user ids per container), and holds a PostgreSQL advisory lock so two builds never overlap.
      - **A rebuild erases every user's bets, bet intents, decisions (ACCEPT BET and DON'T BET), tips, notifications and accounts** (TRUNCATE), not only the seeded part. So on AWS it is refused with `"ok": false` and nothing changed: (a) while any bet intent is still being submitted or has an unclear answer (SUBMISSION_PENDING or SUBMISSION_UNKNOWN; reconcile first, `"reset"` does not override this), (b) when people made a bet intent or a tip decision since the last build, unless the event has `"reset": true` (the owner erases that history on purpose), (c) when it would serve more than 2 users. So once someone has clicked on dev, a refresh or a newly invited person needs `"reset": true`.
      - Size limit: the build runs in the API Lambda, which has 29 s. Measured locally (2026-12-16): about 6 s for one user, 17 s for two and 26 s for three; the Lambda (512 MB, arm64) is likely slower and an Aurora resume adds 13 to 15 s. Call `GET /v1/health` first to wake the database. The limit is `AWS_SEED_MAX_USERS = 2` in `betai/api/lambda_handler.py`; more people need a build that runs one user per invoke or a separate function with a longer timeout (not built yet).
      - The first sign-in does NOT build DEMO data. A rebuild was measured locally at about 6 s for one user and about 17 s for two users (2026-12-16), too slow next to the 29 s API timeout and an Aurora resume. So a new Cognito user sees empty pages until the next seed operation; send one with their `authSubject`, or the plain seed once their row exists.
      - Names: a seed skips a database that is already seeded, so a seeded dev database keeps the names it was built with (for example the provider "Paper trading" and bookmakers ending in "(fictional)") until the DEMO world is rebuilt; a fresh or rebuilt one uses "Paper wallet" and plain "DemoBook" names.
   5. `aws rds disable-http-endpoint --resource-arn <cluster arn>`, so the cluster matches Terraform again.
3a. **Welcome email and your own sender (optional).** The welcome email and the code email are part of the user pool (`terraform/modules/auth/templates/*.html.tftpl`); changing them is an in-place update of the pool, never a replacement (the schema and the username attributes are untouched). Run `terraform plan` and check it says "update in-place" for `aws_cognito_user_pool.this` before anyone approves an apply. By default Cognito sends from `no-reply@verificationemail.com`, limited to 50 emails a day for the whole AWS account. To send from your own address: (1) in Amazon SES, in the region Cognito uses for the pool (see the region note below), verify the address or the whole domain; (2) ask SES for production access, otherwise it can only email verified addresses; (3) set the repository variables `SES_FROM_EMAIL` (for example `bet-ai <hello@example.com>`) and `SES_IDENTITY_ARN` (`arn:aws:ses:eu-north-1:<account>:identity/<address or domain>`) as `TF_VAR_ses_from_email` and `TF_VAR_ses_identity_arn` in the deploy workflow environment, and deploy; (4) add DKIM (and SPF) records for the domain so the email is not marked as spam. Leave both empty to keep Cognito's sender. Set both before the first real invite: the default sender is capped at 50 emails a day and often lands in Spam, so tell the person to look in Spam if the email does not arrive. Terraform now refuses a plan that sets `ses_from_email` without `ses_identity_arn`. Not verified: which SES region Cognito uses for eu-north-1 (the identity ARN must be in the region Cognito supports for the pool, which may not be eu-north-1: check the Cognito documentation before turning this on). A friendly from-name goes in the sender, for example `bet-ai <hello@example.com>`. The identity function now also needs `cognito-idp:AdminUpdateUserAttributes` and the `PATCH` route, which this branch adds (the API Gateway change is in place). Not verified on AWS yet: whether Cognito accepts the custom invite text with its own sender (if the apply is refused, set the two SES variables). `docs/MULTITENANCY.md` explains the link in the email and why the password is not in it.
3. **Create the owner in Cognito** (self sign-up is off). Since the multitenancy change Terraform creates the administrator from `ADMIN_EMAIL`; by hand it is: `aws cognito-idp admin-create-user --user-pool-id <id> --username <email> --user-attributes Name=email,Value=<email> Name=email_verified,Value=true`. Cognito emails a temporary password (valid 3 days). The first sign-in happens on bet-ai's own screen: it asks for that temporary password, then "Choose your own password" (14 characters with a lowercase letter, a capital, a number and a symbol). Prod requires TOTP MFA and the same screen walks through adding a code app. No Cognito hosted page is involved; it stays configured (domain, callback and logout URLs) only so the old `/auth/callback` path keeps working (a session from that path also uses the logout URL on Sign out, to end the hosted cookie session), and as a fallback if the in-app screens ever need to be bypassed. Plan to remove the hosted domain together with that path at the first release after 2027-03-01. If the owner tries "Forgot your password?" before the first sign-in, the screen says to sign in with the temporary password first (Cognito cannot reset a password still in that state). No infrastructure change was needed: the app client already allows `ALLOW_USER_SRP_AUTH` and `ALLOW_REFRESH_TOKEN_AUTH`, and the CSP already allows `cognito-idp.<region>.amazonaws.com`.
4. **Tighten the CSP**: set `api_connect_origin` to `terraform output -raw api_url` and apply again. Done for dev on 2026-12-16 as the default in `terraform/envs/dev/variables.tf` (`https://7bie4iztb7.execute-api.eu-north-1.amazonaws.com`); after the next deploy the CSP `connect-src` names that origin instead of `https://*.execute-api.eu-north-1.amazonaws.com`.
5. **Confirm the SNS email subscription** and check the budget in the Billing console. For dev this needs the repository variable `ALARM_EMAIL` first (not set as of 2026-12-16, so no alarm or budget email reaches anyone yet).
6. **Smoke test:** open `web_url`, check `GET <api_url>/v1/health` answers, and that another `/v1/` route answers 401 without a token.
7. **Reconciliation schedule** (optional): the `bet-ai-<stage>-reconcile` schedule is created DISABLED. To switch it on, set `reconcile_schedule_enabled = true` for the stage and apply in a reviewed change. In dev and test it keeps Aurora from pausing (`docs/COST_ESTIMATE.md`). It only sends status queries.
8. Bookmaker secrets (Stage 7 only) are created by the owner under `bet-ai/<stage>/bookmaker/` encrypted with the `alias/bet-ai-<stage>-bookmaker` key. LIVE mode stays disabled.

9. **AWS WAF** (optional, planned before LIVE mode): set `waf_enabled = true` for the stage and apply in a reviewed change. The plan creates a web ACL, a log group `aws-waf-logs-bet-ai-<stage>-web` and a logging configuration, all in us-east-1, and updates the CloudFront distribution in place (`web_acl_id`). The deploying role needs WAFv2 permissions in us-east-1 plus `logs:PutResourcePolicy` and `logs:DescribeResourcePolicies` (WAF adds the log group resource policy itself). It costs about USD 11 a month per stage (`docs/COST_ESTIMATE.md`); raise the prod budget first. After the apply, check the web app still loads and look at the ACL's sampled requests in the WAF console. It does not cover the HTTP API (`docs/AWS_ARCHITECTURE.md` section 10). To remove it, set `waf_enabled = false` and apply: the distribution is detached first, then the ACL is deleted.

### AI analyst after the apply (ADR 0020)

The apply creates two **empty** secrets (`bet-ai/<stage>/ai/anthropic`, `.../openai`), the AI queue and DLQ, the results bucket, the analyst Lambda and the AI keys function. Nothing needs a value at apply time. Then: run the migration (it adds `ai_limits`, `ai_usage_daily`, `ai_analyses`; grant them to `betai_execution` only if that role ever needs them, it does not today), sign in as the administrator, open People, AI keys and limits, and paste a key for each provider you want. Until then a chosen model answers "no key yet". To switch the analyst off, set both limits to 0.

## 6a. Cold start after Aurora auto-pause (dev and test)

The Aurora database pauses after 300 idle seconds in dev and test (`min_capacity = 0`, `seconds_until_auto_pause = 300`). That is what keeps dev at a few dollars a month. The price is a slow first request after a pause.

**Measured on dev, 2026-12-16** (public `GET /v1/health` with curl, three calls in a row after an idle spell):

| Call | Answer | Time |
|---|---|---:|
| 1 | 500 `{"message":"Internal Server Error"}` (from API Gateway, not from the app) | 29.9 s |
| 2 | 200, database OK | 13.1 s |
| 3 | 200, database OK | 0.4 s |

**Cause.** The first connection to a paused cluster starts the resume and simply waits for it. The connection had no timeout, so it waited longer than the API Lambda's 29 s timeout. Lambda stopped the invocation, API Gateway answered its own bare 500, and the timed-out Lambda instance was thrown away, so call 2 started a fresh instance: about 11 s passed before the route ran (the `timeUtc` in its answer), then about 2 s in the database. The start-up time of a fresh instance is not changed by this fix.

**What the app does now** (`backend/src/betai/db/waking.py`, `apps/web/src/api/waking.ts`):

- Each connection attempt has a 5 s `connect_timeout`. A connection error (not a wrong password or a missing database) is retried with backoff for up to 20 s, and on Lambda the waiting stops 4 s before the invocation deadline, so the Lambda always answers in time.
- If the database is still not ready the API answers **503 `DATABASE_WAKING`** with `Retry-After: 5` instead of a 500, and `GET /v1/health` answers 503 with `"database": "WAKING"`. The Lambda instance stays warm, so the next call is fast.
- Only opening a connection is retried, never a statement. The server never repeats a request, and ACCEPT BET keeps its idempotency key and its once-only semantics.
- The web app tries GET requests again by itself for at most 45 s in all (a try still running at 45 s is stopped) and says "Waking up the server. This takes about 15 seconds." After that it shows the normal error with Try again. POST and PATCH (ACCEPT BET, DON'T BET, settings) are never repeated automatically.

This is tested locally with fake engines and mocked 503s; it has not been seen on AWS yet. It is merged on main (PR #52) but not deployed: every Deploy run since 2026-12-16 stops at the plan until the owner re-runs `terraform/bootstrap` (`docs/STATUS.md`). On 2026-12-17 the live dev API still answered the first `GET /v1/health` after a pause with a bare 500 after 29.4 s, then 200 after 13.7 s and 0.2 s. Check after the next successful deploy: wait more than 5 idle minutes, then call `GET <api_url>/v1/health` and expect either 200 or 503 with `"database": "WAKING"` within about 25 s, never a bare 500.

**Turning auto-pause off in dev** (not done; it costs money). In `terraform/envs/dev/main.tf` change one line in `config.database`:

```hcl
      min_capacity             = 0.5   # was 0: never pauses, no cold start
```

`seconds_until_auto_pause` is then ignored. The cluster runs at least 0.5 ACU all month: about 0.5 x 730 x 0.14, roughly **USD 51 a month more** for dev (`docs/COST_ESTIMATE.md`), which is over the dev budget of USD 50. Merge it as a normal reviewed change; the pipeline applies it. The same line in `terraform/envs/test/main.tf` does the same for test.

## 7. Teardown of a disposable stage (dev or test)

```powershell
cd terraform/envs/dev
terraform plan -destroy
terraform destroy
```

Dev and test have no deletion protection and use `force_destroy` on buckets, but since 2026-12-16 the database still takes a final snapshot (`bet-ai-<stage>-final`) and keeps its automated backups until their retention ends (`final_snapshot` and `keep_automated_backups`, both true by default). A second destroy fails while a snapshot with that name exists: delete or rename the old one first. The pipeline never destroys: its plan job refuses any plan that deletes a stateful resource unless a manual run sets `allow_destroy`. Prod cannot be destroyed in one step: deletion protection must be switched off in a reviewed change first, and prod keeps a final snapshot. Destroy the bootstrap state bucket last, by hand, only when nothing uses it.

## 8. CI

### What exists today

Five workflows exist in the repository's workflows folder. `desktop.yml` builds the desktop apps and publishes them to the GitHub Release `desktop-latest` (no AWS access; see `apps/desktop/README.md` and section 9). The other four: `backend-ci.yml` (ruff, mypy, pytest, OpenAPI drift), `web-ci.yml` (generated types drift, typecheck, vitest, build, and a non-blocking Playwright job), `terraform-ci.yml` (fmt, validate for dev, test and prod, `terraform test`) and `deploy.yml` (the three CI workflows as a gate, build, plan, destroy guard, apply, migrate, publish web, smoke test). All four run on GitHub runners; `deploy.yml` has deployed `dev` since 2026-12-15. The OIDC plan role (`AWS_PLAN_ROLE`) and the dev apply role (`AWS_ROLE_DEV`) exist in AWS; `AWS_ROLE_TEST` and `AWS_ROLE_PROD` are not created yet, so test and prod cannot be applied. The Terraform checks (`terraform/scripts/check.sh` or `npm run terraform:check`) need no credentials. See `docs/CICD.md` for triggers, safety properties and what the owner must set.

### Not built yet

1. `terraform providers lock` for linux and windows, and checkov in CI (tflint is optional and never fails the job).
2. Branch protection on `main` with required checks (the CI gate inside `deploy.yml` protects the deploy, not the merge).
3. Any automatic apply to test or prod: those stay behind required reviewers on the GitHub Environment, with OIDC to a dedicated per stage apply role (plus one read-only plan role) and never a stored access key.

## 9. Desktop downloads (GitHub Release, not AWS)

The desktop apps (`apps/desktop`, ADR 0021) are not deployed to AWS. `.github/workflows/desktop.yml` builds them on GitHub runners and, on `main`, replaces the files of the GitHub Release `desktop-latest`:

1. Push a change under `apps/desktop/`, the brand icons or the workflow to `main`, or start Desktop apps by hand (Actions, Desktop apps, Run workflow, branch `main`).
2. The three build jobs run (about 10 to 25 minutes each the first time, faster with the Rust cache), then the publish job uploads the files, `SHA256SUMS` and `latest.json` and moves the `desktop-latest` tag to the commit.
3. The Get the app page shows the new files on the next visit (it caches the file list for 10 minutes per tab).

The app address comes from `apps/desktop/desktop.config.json`, or the repository variables `BETAI_APP_URL` and `BETAI_AUTH_ORIGINS`. If the dev CloudFront address or the Cognito domain changes, update that file (or the variables) and the apps rebuild. For signing, add the secrets listed in `apps/desktop/README.md`. The web CSP change that lets the page read the file list (`connect-src https://api.github.com`) reaches the live site with the next dev deploy.

