mock_provider "aws" {
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012" }
  }
  mock_data "aws_availability_zones" {
    defaults = { names = ["eu-north-1a", "eu-north-1b", "eu-north-1c"] }
  }
  mock_data "aws_cloudfront_cache_policy" {
    defaults = { id = "658327ea-f89d-4fab-a63d-7e88639e58f6" }
  }

  mock_resource "aws_kms_key" {
    defaults = {
      arn    = "arn:aws:kms:eu-north-1:123456789012:key/11111111-2222-3333-4444-555555555555"
      key_id = "11111111-2222-3333-4444-555555555555"
    }
  }
  mock_resource "aws_iam_role" {
    defaults = { arn = "arn:aws:iam::123456789012:role/mock-role" }
  }
  mock_resource "aws_sqs_queue" {
    defaults = {
      arn = "arn:aws:sqs:eu-north-1:123456789012:mock-queue"
      url = "https://sqs.eu-north-1.amazonaws.com/123456789012/mock-queue"
    }
  }
  mock_resource "aws_s3_bucket" {
    defaults = { arn = "arn:aws:s3:::mock-bucket" }
  }
  mock_resource "aws_cloudwatch_log_group" {
    defaults = { arn = "arn:aws:logs:eu-north-1:123456789012:log-group:/mock" }
  }
  mock_resource "aws_lambda_function" {
    defaults = {
      arn        = "arn:aws:lambda:eu-north-1:123456789012:function:mock"
      invoke_arn = "arn:aws:apigateway:eu-north-1:lambda:path/2015-03-31/functions/arn:aws:lambda:eu-north-1:123456789012:function:mock/invocations"
    }
  }
  mock_resource "aws_sns_topic" {
    defaults = { arn = "arn:aws:sns:eu-north-1:123456789012:mock-topic" }
  }
  mock_resource "aws_cloudfront_distribution" {
    defaults = { arn = "arn:aws:cloudfront::123456789012:distribution/EMOCK" }
  }
  mock_resource "aws_cognito_user_pool" {
    defaults = {
      arn = "arn:aws:cognito-idp:eu-north-1:123456789012:userpool/eu-north-1_mock"
      id  = "eu-north-1_mockpool"
    }
  }
  mock_resource "aws_apigatewayv2_api" {
    defaults = { execution_arn = "arn:aws:execute-api:eu-north-1:123456789012:mockapi" }
  }
  mock_resource "aws_rds_cluster" {
    defaults = {
      arn                 = "arn:aws:rds:eu-north-1:123456789012:cluster:mock"
      cluster_resource_id = "cluster-ABCDEFGHIJKLMNOP"
      master_user_secret  = [{ secret_arn = "arn:aws:secretsmanager:eu-north-1:123456789012:secret:rds!cluster-mock", kms_key_id = "mock", secret_status = "active" }]
    }
  }
  mock_resource "aws_secretsmanager_secret" {
    defaults = { arn = "arn:aws:secretsmanager:eu-north-1:123456789012:secret:bet-ai/dev/ai/mock-AbCdEf" }
  }
}

mock_provider "archive" {}

variables {
  stage                   = "dev"
  region                  = "eu-north-1"
  api_role_arn            = "arn:aws:iam::123456789012:role/bet-ai-dev-api"
  queue_kms_key_arn       = "arn:aws:kms:eu-north-1:123456789012:key/11111111-2222-3333-4444-555555555555"
  bookmaker_secret_prefix = "bet-ai/dev/bookmaker/"
  zip_path                = "does-not-exist/api.zip"
}

run "key_secrets_have_exact_names_and_no_value" {
  assert {
    condition     = toset([for s in aws_secretsmanager_secret.key : s.name]) == toset(["bet-ai/dev/ai/anthropic", "bet-ai/dev/ai/openai"])
    error_message = "The AI key secrets are bet-ai/<stage>/ai/anthropic and bet-ai/<stage>/ai/openai."
  }
  assert {
    condition     = output.secret_prefix == "bet-ai/dev/ai/"
    error_message = "Secret prefix must be bet-ai/<stage>/ai/."
  }
}

run "analyst_runs_outside_the_vpc_and_reads_only_the_two_keys" {
  assert {
    condition     = length(aws_lambda_function.analyst.vpc_config) == 0
    error_message = "The analyst runs outside the VPC (it needs HTTPS to the provider; dev has no NAT)."
  }
  assert {
    condition     = aws_lambda_function.analyst.runtime == "python3.13" && one(aws_lambda_function.analyst.architectures) == "arm64" && aws_lambda_function.analyst.handler == "index.handler"
    error_message = "python3.13 arm64; without a zip the placeholder handler is used (the real one is betai.ai.handler.handler)."
  }
  assert {
    condition     = !contains(keys(one(aws_lambda_function.analyst.environment).variables), "DB_HOST")
    error_message = "The analyst gets no database settings."
  }
  assert {
    condition = alltrue([
      for s in jsondecode(aws_iam_role_policy.analyst.policy).Statement :
      s.Effect == "Deny" || !contains(s.Action, "secretsmanager:GetSecretValue") || length(s.Resource) == 2
    ])
    error_message = "GetSecretValue is allowed on exactly the two AI key secrets."
  }
  assert {
    condition     = alltrue([for s in jsondecode(aws_iam_role_policy.analyst.policy).Statement : !strcontains(jsonencode(s.Action), "*") if s.Effect == "Allow"])
    error_message = "Allowed actions must not contain wildcards."
  }
  assert {
    condition     = length([for s in jsondecode(aws_iam_role_policy.analyst.policy).Statement : s if s.Effect == "Deny" && contains(s.Action, "secretsmanager:*") && contains(s.Resource, "arn:aws:secretsmanager:eu-north-1:123456789012:secret:bet-ai/dev/bookmaker/*")]) == 1
    error_message = "An explicit Deny on bookmaker secrets must exist."
  }
  assert {
    condition     = !anytrue([for s in jsondecode(aws_iam_role_policy.analyst.policy).Statement : anytrue([for a in s.Action : startswith(a, "rds-db:") || startswith(a, "sqs:SendMessage")]) if s.Effect == "Allow"])
    error_message = "The analyst can neither log in to the database nor send messages."
  }
}

run "queue_is_tried_once_encrypted_and_only_the_api_sends" {
  assert {
    condition     = jsondecode(aws_sqs_queue.this.redrive_policy).maxReceiveCount == 1
    error_message = "maxReceiveCount 1: a second delivery would be a second paid model call."
  }
  assert {
    condition     = aws_sqs_queue.this.kms_master_key_id == var.queue_kms_key_arn && aws_sqs_queue.dlq.kms_master_key_id == var.queue_kms_key_arn
    error_message = "Queues are encrypted with the queue key."
  }
  assert {
    condition     = aws_sqs_queue.this.visibility_timeout_seconds >= aws_lambda_function.analyst.timeout * 6
    error_message = "Visibility timeout is at least six times the Lambda timeout."
  }
  assert {
    condition     = aws_sqs_queue.this.message_retention_seconds <= 300 && aws_sqs_queue.dlq.message_retention_seconds <= 86400
    error_message = "A queued job is never worth running after 5 minutes, and a failed one is kept for a day at most."
  }
  assert {
    condition     = strcontains(aws_s3_bucket_policy.results.policy, "OnlyAnalystMayWriteResults") && strcontains(aws_s3_bucket_policy.results.policy, "OnlyKeysFunctionMayWriteKeyState") && strcontains(aws_s3_bucket_policy.results.policy, "arn:aws:iam::123456789012:role/bet-ai-dev-ai-keys")
    error_message = "Only the analyst writes answers and only the AI keys function writes key state."
  }
  assert {
    condition     = strcontains(aws_sqs_queue_policy.this.policy, "OnlyApiRoleMaySend") && strcontains(aws_sqs_queue_policy.this.policy, var.api_role_arn)
    error_message = "Only the API role may send AI jobs."
  }
  assert {
    condition     = aws_lambda_event_source_mapping.analyst.batch_size == 1 && one(aws_lambda_event_source_mapping.analyst.scaling_config).maximum_concurrency == 2
    error_message = "One job per invocation, at most two at once."
  }
}

run "results_bucket_is_private_encrypted_tls_only_and_short_lived" {
  assert {
    condition     = aws_s3_bucket_public_access_block.results.block_public_acls && aws_s3_bucket_public_access_block.results.block_public_policy && aws_s3_bucket_public_access_block.results.ignore_public_acls && aws_s3_bucket_public_access_block.results.restrict_public_buckets
    error_message = "Public access is blocked."
  }
  assert {
    condition     = one(one(aws_s3_bucket_server_side_encryption_configuration.results.rule).apply_server_side_encryption_by_default).sse_algorithm == "AES256"
    error_message = "Results are encrypted at rest."
  }
  assert {
    condition     = one(one(aws_s3_bucket_lifecycle_configuration.results.rule).expiration).days == 1
    error_message = "Results are deleted after one day."
  }
  assert {
    condition     = strcontains(aws_s3_bucket_policy.results.policy, "aws:SecureTransport")
    error_message = "The bucket refuses plain HTTP."
  }
}
