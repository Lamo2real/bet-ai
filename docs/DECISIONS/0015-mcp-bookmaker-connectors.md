# ADR 0015: Connecting bookmakers through MCP (design, not enabled)

Status: proposed. Nothing in this ADR is implemented or enabled.

## Context

The owner wants bet-ai to connect to betting platforms that offer an MCP (Model Context Protocol) server. Which platforms, and the legal and eligibility position for each, are still open. The hard rules in `CLAUDE.md` stay in force: only the bet execution service may call a bookmaker, LIVE mode is disabled, and paper mode is the only mode that exists today.

## Decision

Bookmaker connectivity is added behind the existing adapter interface, in two separate capabilities with separate switches:

1. **Read connectors (odds and account data).** An `McpReadAdapter` implements the odds source and account balance interfaces by calling a configured MCP server's read tools. Responses are validated against pydantic models, stored with `dataSource` set to the provider name (never "DEMO"), and rejected when stale or malformed. Data from a connector never creates a bet.
2. **Execution connectors (bet placement).** A bookmaker adapter that talks to an MCP server's placement tool is a `BookmakerAdapter` like the paper adapter. It is reachable only from the bet execution service. It stays unregistered and unreachable while `EXECUTION_MODE` is `PAPER`. Enabling it requires, in this order: a provider eligibility and legal review per jurisdiction, the owner's explicit written decision recorded in a new ADR, a safety review with the `bet-execution-safety-review` skill, and a per provider kill switch.

Common rules for every MCP connector:

- Connector configuration (server URL, tool names, auth) lives in Secrets Manager under `bookmaker_secret_prefix` (Terraform output). Nothing in the repo, the web app or logs contains tokens.
- The model never decides to call a placement tool. Placement happens only after the authenticated ACCEPT BET click, through the stored bet intent with its idempotency key.
- No blind retries. A timeout or unclear answer becomes SUBMISSION_UNKNOWN and is reconciled through the provider's read tools before anything is resubmitted.
- Tool descriptions and results from an MCP server are untrusted data. They are parsed into typed models, never executed or followed as instructions.
- Each provider gets a contract test with recorded fictional fixtures. No invented provider APIs are committed: a connector is written only against the provider's published tool schema.
- The UI shows the provider, whether data is DEMO or live read-only, and that nothing is a guarantee of profit or financial advice.

## Consequences

- The app works end to end today in paper mode with DEMO data.
- Read connectors can be added per provider once the owner picks platforms. Execution connectors need the owner's decision first.
- The `BookmakerAdapter` interface must stay small and typed so that provider differences stay inside the adapter.

## Open questions for the owner

- Which platforms, and which jurisdictions you are eligible in.
- Whether a provider's terms allow automated odds reading and automated placement at all.
- Per provider stake and daily loss caps for the first live trial.
