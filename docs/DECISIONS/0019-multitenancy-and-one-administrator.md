# 0019. Private accounts for many people and one administrator

Status: Accepted, 2026-12-16

## Context

The app began as a private tool for one owner. The owner now wants other people to use it, each with their own private data, and one administrator (the owner) who adds and removes people and can see and manage their data. Self sign-up must stay off. Money records are append-only (database triggers), and only the owner of an account may approve its bets (hard rule 1).

## Decision

1. **Identity decides who is the administrator.** The Cognito group `admin`, checked on every request from the verified token. A database role would let a bug or a data fix make someone an administrator. The `users.role` column only mirrors it.
2. **A second small function manages sign-ins.** The API runs in a private network with no internet route, and a Cognito VPC endpoint costs money every month. A separate Lambda outside the network, with Cognito user calls on one pool and no database, does it for nothing at idle. It reuses the API code package and checks the group itself.
3. **The administrator manages people and reads data, but never decides for others.** No accepting bets, no lifting STOP BETTING, no changing money limits for someone else. Append-only records are never edited or deleted. Removing a person clears personal data and keeps those records under "Removed user".
4. **Turning someone off is checked in the API as well as in Cognito**, with a short cache, because an issued token stays valid until it expires.

## Consequences

- "Full create, read, update and delete of all data" is deliberately narrower than it sounds: the records that make the money trail trustworthy cannot be changed by anyone, including the administrator. Widening this needs a separate safety review.
- The administrator's address lives in a GitHub variable, not in the repository.
- Two Lambdas serve `/v1`. Route precedence in API Gateway sends `/v1/admin/identity/...` to the identity function.
- The administrator may change only how the app looks for someone. Pick tolerances change what a bet accepts, and alert addresses decide where messages go, so those stay the owner's.
- Editing someone's appearance exists in the API but has no screen yet.
