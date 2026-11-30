# ADR 0016: The API trusts claims verified by API Gateway (AUTH_MODE=cognito-gateway)

- Status: Accepted
- Date: 2026-11-30

## Context

The API Lambda runs in isolated subnets. In dev and test `nat_gateway_count = 0` and the network module only has `sqs` and `secretsmanager` interface endpoints plus the S3 gateway endpoint. The `cognito` mode of `betai/api/auth.py` verifies tokens with `PyJWKClient`, which must fetch `https://cognito-idp.<region>.amazonaws.com/<pool>/.well-known/jwks.json` over the internet. From inside those subnets that request would time out, so every authenticated request would return 401. It fails closed, but the app would be unusable, and neither `terraform validate` nor the unit tests would notice.

API Gateway's JWT authorizer already verifies the token before the Lambda runs: signature (keys from the issuer's `jwks_uri`), `iss`, `aud` or `client_id`, `exp`, `nbf`, `iat` (AWS docs: https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-jwt-authorizer.html). With payload format 2.0 the verified claims arrive in `event.requestContext.authorizer.jwt.claims`.

## Decision

Add `AUTH_MODE=cognito-gateway`, set by Terraform for all stages.

1. Identity comes only from the gateway event (Mangum exposes it as `request.scope["aws.event"]`). No event, no authorizer claims, or no `sub` gives 401 with the plain "Please sign in first." message.
2. The claims are re-checked: `iss` equals the issuer URL built from `COGNITO_USER_POOL_ID`, `token_use` is `access`, `client_id` equals `COGNITO_CLIENT_ID`, `exp` is in the future. A misconfigured authorizer (for example one that also accepts ID tokens, which the AWS docs note cannot be told apart by audience) therefore still fails closed.
3. The `Authorization` header and every `X-` header are never used for identity in this mode.
4. The config refuses `cognito-gateway` without pool id (which carries the region) and client id. `dev` stays refused unless `STAGE=local`, and a missing `AUTH_MODE` still defaults to `dev` and therefore to a refusal outside local.
5. The `cognito` mode (JWKS verification in the Lambda) stays for non-gateway use, such as local tests with a fake key.

## Alternatives

- **NAT gateway** for the Lambda subnets: about 32 USD per month per AZ plus data, to fetch one small public document. Rejected for dev and test cost; prod keeps its configured NAT but does not need it for auth.
- **`cognito-idp` interface endpoint**: not verified. Interface endpoints for Cognito user pools cover the user pool API, and we found no documentation that the `.well-known/jwks.json` path is served through it. Not relied on.
- **Lambda outside the VPC**: would reach the internet, but the Lambda needs private access to Aurora and the VPC is the database boundary. Rejected.
- **Bundle or pre-fetch the JWKS** (at deploy time or in an environment variable): breaks on key rotation. Rejected.

## Consequences

- **The trust boundary for identity is the gateway.** The Lambda must be invocable only through the HTTP API and its authorizer. Checked in Terraform on 2026-11-30: the only `aws_lambda_permission` for the API function is `apigateway.amazonaws.com` with `source_arn` limited to this API's execution ARN; there is no `aws_lambda_function_url` and no other invoke path for it in `terraform/`. (The execution and ingestion Lambdas are separate functions with their own roles and triggers.) A `terraform test` asserts the permission. Anyone with `lambda:InvokeFunction` IAM rights can still invoke the function directly with a forged event, so that right must stay limited to operators (the same path is used for the `betaiAction` operations). Never add a function URL, a second route set without the authorizer, or a wildcard principal.
- Routes with `authorization_type = "NONE"` (only `GET /v1/health`) carry no claims and need none.
- The authorizer audience is the app client id. For Cognito access tokens API Gateway matches it against `client_id`, as documented.
- No JWKS fetch means no dependence on internet egress for sign-in and no cold-start network call.
- Not tested against a real user pool or a real deployment; AWS credentials were not available.
