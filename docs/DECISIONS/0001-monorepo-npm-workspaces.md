# ADR 0001: Monorepo with npm workspaces

- Status: Superseded by ADR 0013
- Date: 2026-11-29

> Superseded by [ADR 0013](0013-python-terraform-react-serverless.md): the TypeScript backend and shared package are gone, and the repo now has one npm workspace (`apps/web`) next to the Python `backend/` and `terraform/`. Kept as history.

## Context

bet-ai has a shared domain (schemas, odds math, risk checks, state machine), an API, a web app and infrastructure code. All are TypeScript. The API and the web app must agree exactly on the shape of every request and response. One person maintains everything.

## Decision

Use a single repository with npm workspaces: `packages/core`, `apps/api`, `apps/web` and `infra`. `@bet-ai/core` is built first and consumed by the API and web app as a normal dependency. Root scripts (`npm run dev`, `npm test`, `npm run typecheck`, `npm run synth`) orchestrate the workspaces.

## Alternatives

- **Separate repositories:** contract drift between API and web, more release overhead for one person.
- **pnpm or Yarn workspaces:** slightly faster installs, but an extra tool to install and explain; npm ships with Node 22.
- **Nx or Turborepo:** caching and task graphs are not needed at this size.

## Consequences

- One `npm install` at the root; one lockfile.
- Contract changes in `packages/core/src/schemas.ts` break the API and web typecheck immediately, which is the goal.
- Core must be built before dependants (`npm run build -w @bet-ai/core`), handled by root scripts.
- If build times grow, Turborepo can be added later without restructuring.
