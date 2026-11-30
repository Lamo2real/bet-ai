# ADR 0003: Fastify API running locally and on AWS Lambda

- Status: Superseded by ADR 0013
- Date: 2026-11-29

> Superseded by [ADR 0013](0013-python-terraform-react-serverless.md): the API is now FastAPI served on Lambda through Mangum (`backend/src/betai/api`). Kept as history.

## Context

The API must run on a laptop without AWS for development and tests, and in AWS behind API Gateway for the deployed app. Traffic is one user with bursts around kick-off, so always-on servers would mostly sit idle.

## Decision

Write the API once as a Fastify 5 app (`apps/api`). Locally it listens on port 4000. In AWS the same app runs inside Lambda via `@fastify/aws-lambda`, behind an API Gateway HTTP API with a Cognito JWT authorizer. Route handlers are tested with `fastify.inject()`. The bet execution service runs as a separate Lambda with its own IAM role, fed by SQS.

## Alternatives

- **Express:** older, slower, weaker schema and plugin story.
- **One Lambda handler per route (no framework):** more boilerplate and harder local development.
- **ECS Fargate:** suited to long-running or persistent services; unnecessary cost for this traffic. Revisit if live in-play streaming needs persistent connections.
- **NestJS:** heavy abstractions for a small API.

## Consequences

- Identical behaviour locally and in AWS; integration tests run without a network.
- Cold starts add latency on the first request; mitigated by a small esbuild bundle (`scripts/bundle-lambda.mjs`) and optional provisioned concurrency later.
- Long-running jobs (ingestion, reconciliation) must be separate Lambdas or schedules, not API requests.
- Plugins already chosen: `@fastify/helmet`, `@fastify/cors`, `@fastify/rate-limit`.
