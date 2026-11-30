# auth

Cognito user pool for a single private owner.

- Self sign-up is off (`allow_admin_create_user_only = true`). The owner is created by an administrator (see `docs/DEPLOYMENT.md`).
- Password policy: 14 characters minimum, lower, upper, digit and symbol required.
- MFA: authenticator app (TOTP) only. `OPTIONAL` in dev and test, `ON` (required) in prod.
- Prod also gets the Plus tier with full-function threat protection and deletion protection.
- SPA app client: no secret, authorization code flow only (PKCE from the browser), SRP sign-in, token revocation on, user existence errors hidden.
- Hosted domain `<domain_prefix>.auth.<region>.amazoncognito.com`. The prefix must be unique per region.

Outputs: `user_pool_id`, `user_pool_arn`, `client_id`, `issuer_url`, `hosted_domain_url`.
