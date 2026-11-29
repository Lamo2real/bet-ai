# ADR 0011: Cognito authentication with a local dev mode

- Status: Accepted
- Date: 2026-11-29

## Context

The app is private and controls money, so strong authentication is required from day one. Local development and automated tests should not need AWS.

## Decision

- **AWS:** Amazon Cognito user pool with hosted sign-in, MFA (TOTP) required, self sign-up disabled (the owner is created by an admin). API Gateway uses a Cognito JWT authorizer, and the Fastify app verifies the token again with `aws-jwt-verify` (issuer, audience, expiry, signature) and scopes every query by user id.
- **Local:** `AUTH_MODE=dev` gives a single local user with no password.
- **Guard:** the API refuses to start when `AUTH_MODE=dev` and `NODE_ENV=production`. CDK sets `AUTH_MODE=cognito` and a CDK assertion test checks it.
- Tokens are held in memory in the browser, never in `localStorage`.

## Alternatives

- **Auth0, Clerk or similar:** extra vendor and cost; Cognito is native to the chosen cloud.
- **Custom username and password:** reinventing a security-critical component.
- **Basic auth or IP allowlist:** too weak for money-moving actions.

## Consequences

- Strong auth in AWS with low cost for one user.
- Tests run fully offline in dev mode.
- Multi-user support later only needs more Cognito users; data is already scoped by user id.
- Cognito hosted UI styling is limited; acceptable for a private app.
