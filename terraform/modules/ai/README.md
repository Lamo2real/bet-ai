# Module: ai

The optional AI analyst (ADR 0020, docs/AWS_ARCHITECTURE.md).

* `aws_secretsmanager_secret.key["anthropic"|"openai"]`: `bet-ai/<stage>/ai/anthropic` and `.../openai`,
  created **empty** (no secret version). The administrator adds a key in the app ("AI keys"); that function
  (in the api module) can write and tag them but never read them. Only the analyst role may read them.
* `aws_sqs_queue.this` (`bet-ai-<stage>-ai`) and its DLQ, encrypted with the shared queue key,
  `maxReceiveCount = 1`, only the API role may send.
* `aws_s3_bucket.results`: private, AES256, TLS only, objects deleted after one day.
* `aws_lambda_function.analyst`: python3.13 arm64, **no VPC** (it needs HTTPS to the provider and dev has no
  NAT gateway), handler `betai.ai.handler.handler` from the API zip, batch size 1, at most 2 at once.
  Its role has an explicit Deny on bookmaker secrets and database logins.

Offline tests: `terraform -chdir=terraform/modules/ai test` (mocked provider). Never apply from here.
