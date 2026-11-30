# ADR 0004: PostgreSQL on RDS, PGlite for local development

- Status: Superseded by ADR 0013
- Date: 2026-11-29

> Superseded by [ADR 0013](0013-python-terraform-react-serverless.md): PostgreSQL stays, but AWS uses Aurora Serverless v2 and local development uses an embedded PostgreSQL 16 ([ADR 0014](0014-local-postgres.md)). PGlite is no longer used. Kept as history.

## Context

The data is relational (fixtures, players, markets, snapshots, recommendations, bet intents, audit events) and needs transactions, unique constraints for idempotency and exact `numeric` types for money and odds. Local development should not require Docker or a database install.

## Decision

Use PostgreSQL everywhere. In AWS: Amazon RDS for PostgreSQL in private subnets, encrypted with KMS, with automated backups and point-in-time restore. Locally and in tests: PGlite (PostgreSQL compiled to WebAssembly) stored in `apps/api/.data/` or in memory. Drizzle ORM defines the schema and migrations. `DATABASE_URL` switches to a real PostgreSQL when set (driver `postgres`).

## Alternatives

- **Aurora PostgreSQL or Aurora Serverless v2:** higher minimum cost for a single-user workload; possible later if scaling needs it.
- **DynamoDB:** poor fit for relational queries, constraints and decimal arithmetic.
- **SQLite locally, PostgreSQL in AWS:** dialect differences would hide bugs.
- **Docker PostgreSQL locally:** works, but adds a dependency; kept as an optional path.

## Consequences

- Same SQL dialect in tests and production, so constraints and `numeric` behave identically.
- Integration tests are fast and isolated (fresh in-memory DB per suite).
- PGlite is single-connection and not for production; the API refuses to use it when `NODE_ENV=production` without `DATABASE_URL`.
- Lambda connection management needs care; RDS Proxy is an option if connections become a problem.
