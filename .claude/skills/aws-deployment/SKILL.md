---
name: aws-deployment
description: Change, test, synthesize or deploy the bet-ai AWS CDK infrastructure in infra/ (Cognito, API Gateway, Lambda, RDS, SQS, Secrets Manager, CloudFront, budgets). Use for any infra change or deployment question.
---

# AWS deployment (bet-ai)

## Where things live

- CDK app and stacks: `infra/` (TypeScript, aws-cdk-lib v2). Assertion tests in `infra/test/`.
- Lambda bundle: `apps/api/scripts/bundle-lambda.mjs` (esbuild), built by `npm run build -w @bet-ai/api`.
- Architecture: `docs/ARCHITECTURE.md`, `docs/AWS_ARCHITECTURE.md`; security rules: `docs/SECURITY.md`; runbooks: `docs/OPERATIONS.md`; ADR 0005.

## Non-negotiable rules

1. **Never deploy without the user's explicit approval in chat** for that deploy, stage and expected cost. Deploying, bootstrapping and destroying are user-approved actions. Synth and tests are always fine.
2. Never put secrets in code, context, env files or CDK outputs. Secrets live in Secrets Manager; names follow `bet-ai/<stage>/<kind>/<name>`.
3. RDS in private subnets, not publicly accessible, KMS encrypted, backups on.
4. Only the execution Lambda role may read bookmaker secrets. Ingestion role reads feed secrets only. API role reads neither.
5. API Lambda env: `AUTH_MODE=cognito`, `NODE_ENV=production`. Every route except `/v1/health` uses the Cognito JWT authorizer.
6. SQS queues have DLQs and KMS encryption. S3 blocks public access and enforces TLS; CloudFront uses origin access control.
7. AWS Budget with alerts at 50%, 80% and 100% exists for every stage.
8. Separate stages (`-c stage=dev|test|prod`) with separate resources and secrets.

Every rule above must have a CDK assertion test.

## Commands

```
npm run typecheck -w @bet-ai/infra
npm run test -w @bet-ai/infra
npm run synth                        # cdk synth --quiet
npm run diff -w @bet-ai/infra        # needs AWS credentials
npm run deploy:dev -w @bet-ai/infra  # ONLY after explicit user approval
npm run destroy:dev -w @bet-ai/infra # ONLY after explicit user approval
```

Do not run `npm install` or add packages; use the installed aws-cdk-lib and constructs.

## Before asking for deploy approval, report

Stage, stacks, resources created or replaced (from `cdk diff`), estimated monthly cost, secrets the user must create, and teardown command.
