# ADR 0005: AWS CDK instead of Terraform

- Status: Superseded by ADR 0013
- Date: 2026-11-29

> Superseded by [ADR 0013](0013-python-terraform-react-serverless.md): infrastructure is Terraform in `terraform/` and the CDK app was deleted. Kept as history.

## Context

The brief asks to choose AWS CDK or Terraform and explain why. The whole application is TypeScript and only AWS is targeted.

## Decision

Use AWS CDK v2 in TypeScript (`infra/`), with one app and stage-parameterised stacks (`-c stage=dev|test|prod`). Test the synthesized templates with `aws-cdk-lib/assertions` in vitest.

## Alternatives

- **Terraform (HCL):** strong multi-cloud ecosystem, but a second language and toolchain, separate state management (S3 plus lock table), and no shared types with the app.
- **AWS SAM:** good for Lambda-only stacks, weaker for VPC, RDS and CloudFront composition.
- **Pulumi:** TypeScript too, but requires a separate state backend or service.

## Consequences

- One language, TypeScript end to end: the same engineer and tools for app and infra; constants can be shared.
- State lives in CloudFormation; no extra state backend to secure.
- Security rules (no public RDS, only exec role reads bookmaker secrets, Cognito authorizer on routes) are enforced by unit tests on the template.
- Requires CDK bootstrap per account and region before the first deploy, which needs the user's AWS approval.
- Locks the infra to AWS, which matches the brief.
