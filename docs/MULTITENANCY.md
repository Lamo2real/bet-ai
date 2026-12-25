# People, private accounts and the administrator

Status: **implemented in code and tests, deployed state in `docs/STATUS.md`.** Decision record: `docs/DECISIONS/0019-multitenancy-and-one-administrator.md`.

## What it means

- **Every person has a private account.** All data (settings, picks, bets, accounts, notifications) belongs to one user id and every route reads only the signed-in user's rows. `backend/tests/api/test_tenant_isolation.py` proves that person A cannot read or change person B's bets, picks, notifications, accounts, settings, AI analyst results or performance (every list holds only the caller's rows, every lookup by another person's id is a 404, and nothing B does changes what A sees); `test_admin.py` covers the administrator side.
- **Nobody signs themselves up.** The Cognito user pool has self sign-up off. A person exists only when the administrator invites them on the People page.
- **There is one administrator.** Being the administrator means being a member of the Cognito group `admin`. The group is created by Terraform and holds the person named by `TF_VAR_admin_email` (a GitHub repository variable `ADMIN_EMAIL`, never a committed file). Nothing in the app can add anyone to the group.

## What the administrator can do

| Thing | Allowed | Where |
|---|---|---|
| See everyone, with last sign-in, waiting picks, bets | Yes | `GET /v1/admin/users` |
| Add a person (email and name; they get the welcome email with a temporary password), rename them, send the welcome email again | Yes | identity function (`POST`, `PATCH`, `.../resend`), then `POST /v1/admin/users/sync` copies the name and email into the app's row |
| Turn a person off (locked out within 15 seconds) and back on | Yes | `POST /v1/admin/users/{id}/status` and identity function |
| Delete a person (sign-in deleted; name, email, contact details and notifications cleared; STOP BETTING stays on) | Yes | `DELETE /v1/admin/users/{id}` and identity function |
| Read a person's settings, picks, bets, accounts, notifications | Yes | `GET /v1/admin/users/{id}/...` |
| Change how the app looks for a person (appearance only, not the time zone) | Yes, API only (no screen yet) | `PATCH /v1/admin/users/{id}/settings` |
| Delete a person's notification | Yes | `DELETE .../notifications/{id}` |
| Switch STOP BETTING **on** for a person | Yes | `POST /v1/admin/users/{id}/stop` |
| Switch STOP BETTING off, change money limits, paper or live mode, pick tolerances, where alerts go or the time zone (it moves the daily limit window) for a person | **No.** Refused with `OWNER_ONLY` (only appearance without the time zone is allowed) | `services/admin.py` |
| Accept or decline a bet for a person | **No.** There is no such route. Only the owner's own signed-in click creates a bet intent (hard rule 1) | |
| Turn off or remove the administrator, or any member of the `admin` group | **No** | API and identity function |
| Edit or delete recommendations, bet intents, bets, settlements, decisions, the audit trail | **No.** They are append-only by design (database triggers), so removing a person keeps them under the name "Removed user" | |

Every administrator action is audited with actor `admin:<id>` (never as the person), and the person is told when the administrator switched STOP BETTING on. The audit trail never stores a person's alert email address or Telegram chat id (a settings change records `changed`, or null when cleared). Removing a person keeps their settings row with STOP BETTING on and their contact details cleared, and the execution worker refuses queued bets of an account that is not active, so a bet accepted just before removal is never placed.

## Keeping Cognito and the app's database in step

Cognito is the source of truth for who can sign in, their email and their name (attribute `name`). The app keeps its own row per person. `POST /v1/admin/users/sync` (administrator only) takes the list of sign-ins the identity function returned and brings the rows in line: it adds the missing ones, copies a changed name or a missing email, and never changes a role or a status and never brings a removed person back. It is idempotent (a second call changes nothing and writes no audit event), so every partial failure is fixed by the next load of the People page, which calls it whenever the two lists differ:

| Step that failed | What the owner sees | How it is repaired |
|---|---|---|
| Add: sign-in made, row not yet | Person listed as Invited | The next People load syncs the row |
| Rename: Cognito changed, row not yet | New name (Cognito wins) | The next People load syncs the row. A rename that failed in Cognito puts the old name back at once with a message |
| Delete: app data cleared, Cognito delete failed | "Removal not finished" and a Finish removing button | Delete again: clearing a removed row is a no-op and a sign-in that is already gone (404) counts as done |
| Turn off/on | The web page turns the app row off first and the sign-in on first when turning on, so nobody is ever half on | Repeat the action |

Names are 1 to 80 printable characters (no `<` or `>`). Emails are folded to lower case and refused if they contain characters that could break a link (`"`, `'`, `<`, `>`, `&`, `%`). The same address in another case is a duplicate (the pool is case insensitive): "Someone with this email already has a sign-in." Every sync that adds or renames writes an audit event (`ADMIN_USER_ADDED`, `ADMIN_USER_RENAMED`, actor `admin:<id>`), as do turning off, on and removing.

## The welcome email and the first sign-in

The email is set on the user pool (`invite_message_template`, in place, `terraform/modules/auth/templates/invite.html.tftpl`): a headline, one Open bet-ai button, the email, the temporary password in large type and three numbered steps. The button opens `<web origin>/?email={username}`: the sign-in screen with the email filled in and the cursor on the password. **The temporary password is not in the link** (decision and reasons in `docs/SECURITY.md`). The reset and confirm code email uses the same look (`verification_message_template`).

Rendered previews (light and dark): `node scripts/render-emails.mjs <folder>`.

Sender: Cognito's own address (`no-reply@verificationemail.com`, 50 emails a day for the whole AWS account) unless the owner sets `TF_VAR_ses_from_email` and `TF_VAR_ses_identity_arn` (see `docs/DEPLOYMENT.md`).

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
