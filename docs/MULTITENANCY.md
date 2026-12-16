# People, private accounts and the administrator

Status: **implemented in code and tests, deployed state in `docs/STATUS.md`.** Decision record: `docs/DECISIONS/0019-multitenancy-and-one-administrator.md`.

## What it means

- **Every person has a private account.** All data (settings, picks, bets, accounts, notifications) belongs to one user id and every route reads only the signed-in user's rows. `backend/tests/api/test_admin.py` proves that one person's change does not show up for another.
- **Nobody signs themselves up.** The Cognito user pool has self sign-up off. A person exists only when the administrator invites them on the People page.
- **There is one administrator.** Being the administrator means being a member of the Cognito group `admin`. The group is created by Terraform and holds the person named by `TF_VAR_admin_email` (a GitHub repository variable `ADMIN_EMAIL`, never a committed file). Nothing in the app can add anyone to the group.

## What the administrator can do

| Thing | Allowed | Where |
|---|---|---|
| See everyone, with last sign-in, waiting picks, bets | Yes | `GET /v1/admin/users` |
| Invite a person (email with a temporary password), send the invite again | Yes | identity function |
| Turn a person off (locked out within 15 seconds) and back on | Yes | `POST /v1/admin/users/{id}/status` and identity function |
| Remove a person (sign-in deleted; name, email, contact details and notifications cleared; STOP BETTING stays on) | Yes | `DELETE /v1/admin/users/{id}` and identity function |
| Read a person's settings, picks, bets, accounts, notifications | Yes | `GET /v1/admin/users/{id}/...` |
| Change how the app looks for a person (appearance only) | Yes, API only (no screen yet) | `PATCH /v1/admin/users/{id}/settings` |
| Delete a person's notification | Yes | `DELETE .../notifications/{id}` |
| Switch STOP BETTING **on** for a person | Yes | `POST /v1/admin/users/{id}/stop` |
| Switch STOP BETTING off, change money limits, paper or live mode, pick tolerances or where alerts go for a person | **No.** Refused with `OWNER_ONLY` (only appearance is allowed) | `services/admin.py` |
| Accept or decline a bet for a person | **No.** There is no such route. Only the owner's own signed-in click creates a bet intent (hard rule 1) | |
| Turn off or remove the administrator, or any member of the `admin` group | **No** | API and identity function |
| Edit or delete recommendations, bet intents, bets, settlements, decisions, the audit trail | **No.** They are append-only by design (database triggers), so removing a person keeps them under the name "Removed user" | |

Every administrator action is audited with actor `admin:<id>` (never as the person), and the person is told when the administrator switched STOP BETTING on. Removing a person keeps their settings row with STOP BETTING on and their contact details cleared, and the execution worker refuses queued bets of an account that is not active, so a bet accepted just before removal is never placed.

## How it fits together

```
browser --token--> API Gateway (JWT authorizer)
                     |-- /v1/admin/identity/{proxy+} --> identity Lambda (no VPC, no database, Cognito calls on one pool)
                     '-- /v1/{proxy+}               --> API Lambda (VPC, database)
```

The API Lambda has no route to the internet, so it cannot call Cognito. The identity Lambda (`betai.admin_identity.handler`, same zip, different handler) runs outside the network and does only the user calls. Both functions check the `cognito:groups` claim of the verified token. The People page joins the two answers by the sign-in id (`signInId`). Turning off locks the app first, then the sign-in; turning on does the reverse.

An access token carries no email, so the administrator is recognised by the group, not by an address. The `users.role` column is only a mirror for the admin screens, refreshed on sign-in.

Locally (`STAGE=local`, dev auth) the one local user is the administrator and `routes/local_identity.py` stands in for the identity function, backed by the users table.

## Turning a person off takes effect fast, not instantly

The API trusts a user row for 15 seconds per running copy (`USER_CACHE_SECONDS`). The Cognito sign-in is also disabled, so no new token can be created, and a token already issued stops working at the app within those seconds. A removed or turned-off person gets `403 ACCOUNT_DISABLED`.

## Operating it

1. Set the repository variable `ADMIN_EMAIL` (GitHub, Settings, Secrets and variables, Variables). Deploy. Cognito emails the administrator a temporary password.
2. The administrator signs in, chooses a password and sets up an authenticator app.
3. People page (`/admin`): add a person, turn them off, remove them, open their data.
4. The deploy refuses to run while `ADMIN_EMAIL` is empty, because an empty address would delete the administrator's sign-in.
5. A second administrator is a deliberate change: add them to the group `admin` in `terraform/modules/auth`.
