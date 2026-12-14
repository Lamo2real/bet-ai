# api

Dashboard API: Lambda (Python 3.13, arm64) behind an API Gateway HTTP API.

- **Routes.** `GET /v1/health` is public. `GET|POST|PATCH|PUT|DELETE /v1/{proxy+}` use the Cognito JWT authorizer (issuer and audience pinned to this stage's pool and SPA client). Any other path has no route and returns 404 from the gateway.
- **CORS.** Only the web origin (plus `extra_cors_origins`, for the local Vite server in dev). The gateway answers CORS itself (the app's CORS headers are not used on AWS), so it also lists `expose_headers` (`retry-after`, `x-settings-warnings`) for the browser to read those response headers.
- **Throttling and logs.** Stage-wide rate and burst limits. JSON access logs with request metadata only (no headers, tokens or bodies).
- **IAM role.** `rds-db:connect` for its own database user, `sqs:SendMessage` to the execution queue (with the queue KMS key), VPC access. An explicit Deny covers the bookmaker secret prefix and the bookmaker KMS key. The role name is deterministic so the execution queue policy can name it without a cycle.
- **Authentication (ADR 0016).** `AUTH_MODE=cognito-gateway`: the authorizer (issuer = pool URL, audience = app client id, which API Gateway matches against the `client_id` claim of Cognito ACCESS tokens) verifies the token, and the Lambda trusts the claims in `requestContext.authorizer.jwt.claims` (payload format 2.0), re-checking issuer, `token_use`, client id and expiry. It never fetches the JWKS, because the VPC has no internet route in dev and test. The Lambda must be invocable only by this API (`aws_lambda_permission.apigw`, no function URL); a test asserts it.
- **Environment.** `AUTH_MODE`, `COGNITO_USER_POOL_ID`, `COGNITO_CLIENT_ID`, `DB_HOST`, `DB_NAME`, `DB_USER`, `DB_REGION`, `WEB_ORIGIN`, `SEED_DEMO`, `LOG_LEVEL`, `STAGE` as in `docs/MIGRATION_PYTHON_TERRAFORM.md`, plus `EXECUTION_HANDOFF = "queue"` and `EXECUTION_QUEUE_URL` (accepted paper bets are handed to the execution queue, intent id only, ADR 0018). `DATABASE_URL` is local only and is not set.
- **Artifact.** `zip_path` (default `../../../backend/dist/api.zip` relative to an env folder). When the file is missing a placeholder that answers 503 is deployed so `terraform validate` and plans work before the backend is built.
- **Runtime config.** Writes `config.json` (API URL and Cognito ids, all public) to the site bucket with `no-cache`.
