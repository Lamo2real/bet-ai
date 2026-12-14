# waf

AWS WAF (WAFv2) web ACL for the web app's CloudFront distribution. Created only when a stage sets `waf_enabled = true` (off by default in dev, test and prod; the design plans it before LIVE mode, Stage 7).

- **Scope and region.** A web ACL for CloudFront must have scope `CLOUDFRONT` and be created in `us-east-1`, and so must its log group. The pinned AWS provider (6.x) has a per-resource `region` argument, so every resource here sets `region = "us-east-1"` and the module needs no aliased provider. The stage root passes `web_acl_arn` to the `web` module, which sets `web_acl_id` on the distribution.
- **Rules, in order.** Default action allow.
  1. `AWSManagedRulesCommonRuleSet` (priority 10), `AWSManagedRulesKnownBadInputsRuleSet` (20), `AWSManagedRulesAmazonIpReputationList` (30). Override action `none`, so the groups block on their own rule actions.
  2. `rate-limit-api-per-ip` (40): blocks a client IP that sends more than `api_rate_limit_per_ip` (default 300) requests to paths starting with `api_path_prefix` (default `/v1/`) in `rate_window_seconds` (default 300).
  3. `rate-limit-per-ip` (50): blocks a client IP that sends more than `rate_limit_per_ip` (default 1000) requests of any kind in the same window. Both limits must be at least 100: that floor is this module's own choice, stricter than the AWS minimum.
  4. `max-body-size` (60): blocks a body larger than `max_body_bytes` (default 16384). A body larger than the default 16 KB CloudFront inspection limit counts as too large (`oversize_handling = "MATCH"`). The site only allows GET and HEAD, so this rarely fires; the Common rule set also blocks bodies over 8 KB.
- **Metrics.** CloudWatch metrics and sampled requests on the ACL and on every rule (metric names `bet-ai-<stage>-web-*`).
- **Logging.** Log group `aws-waf-logs-bet-ai-<stage>-web` (WAF only delivers to names starting with `aws-waf-logs-`) in us-east-1, retention `log_retention_days` (default 7). The `authorization` and `cookie` headers are redacted. By default only BLOCK and COUNT decisions are kept (`log_all_requests = false`), which keeps cost and personal data (client IPs, paths) low. WAF adds the log group resource policy it needs when the logging configuration is created, so the deploying role needs `logs:PutResourcePolicy` and `logs:DescribeResourcePolicies`.

## What it does not cover: the HTTP API

AWS WAF can be associated with CloudFront, API Gateway REST APIs, Application Load Balancers and a few other services, but **not with API Gateway HTTP APIs**. The SPA calls the HTTP API on its own `execute-api` address, so API traffic never passes through CloudFront and this ACL does not see it. The `rate-limit-api-per-ip` rule only counts `/v1/` requests that reach CloudFront (today those are only probes, which CloudFront answers from S3 with the SPA). It is in place for the day the API is served through CloudFront.

Today the API is protected by API Gateway stage throttling (`throttle_rate_limit`, `throttle_burst_limit`), the Cognito JWT authorizer on every route except `GET /v1/health`, and the backend limits in `backend/src/betai/api/middleware.py` and `limits.py`. Serving the API through CloudFront would need a `/v1/*` cache behavior with the API as an origin, which creates a cycle with the current order (CloudFront first, because its domain is the CORS origin and the Cognito callback), and the `execute-api` address would stay reachable directly unless CloudFront adds an origin check. That is an open design item, not built here.

## Tests

`tests/waf.tftest.hcl` (mocked provider) asserts the scope and region, the three managed rule groups and that they are not overridden to count, the rate limits (per IP, configurable, blocking, API rule scoped to `/v1/`), the body size rule, metrics and sampling on every rule, and the logging configuration (log group name, region, retention, `authorization` and `cookie` redacted, BLOCK and COUNT filter). The stage roots test the switch (off by default, on attaches the ACL to CloudFront).
