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
}

mock_provider "archive" {}

variables {
  stage                  = "dev"
  region                 = "eu-north-1"
  subnet_ids             = ["subnet-aaaa1111", "subnet-bbbb2222"]
  security_group_id      = "sg-exec0000000000000"
  api_role_arn           = "arn:aws:iam::123456789012:role/bet-ai-dev-api"
  zip_path               = "does-not-exist/api.zip"
  db_host                = "bet-ai-dev.cluster-abc.eu-north-1.rds.amazonaws.com"
  db_name                = "betai"
  db_cluster_resource_id = "cluster-ABCDEFGHIJKLMNOP"
}

run "dlq_max_receive_count_is_one_so_bets_are_never_retried_blindly" {
  assert {
    condition     = jsondecode(aws_sqs_queue.this.redrive_policy).maxReceiveCount == 1
    error_message = "maxReceiveCount must be 1: a bet message is tried once."
  }
  assert {
    condition     = jsondecode(aws_sqs_queue_redrive_allow_policy.dlq.redrive_allow_policy).redrivePermission == "byQueue"
    error_message = "Only the execution queue may redrive into its DLQ."
  }
  assert {
    condition     = aws_sqs_queue.this.visibility_timeout_seconds >= 6 * aws_lambda_function.this.timeout
    error_message = "Visibility timeout must be at least 6 times the Lambda timeout."
  }
  assert {
    condition     = aws_sqs_queue.this.kms_master_key_id != null && aws_sqs_queue.dlq.kms_master_key_id != null
    error_message = "Both queues must be encrypted with the customer key."
  }
}

run "only_the_api_role_may_send_to_the_queue_and_tls_is_required" {
  assert {
    condition = length([
      for s in jsondecode(aws_sqs_queue_policy.this.policy).Statement :
      s if s.Effect == "Deny" && s.Action == "sqs:SendMessage" && try(s.Condition.ArnNotEquals["aws:PrincipalArn"], "") == "arn:aws:iam::123456789012:role/bet-ai-dev-api"
    ]) == 1
    error_message = "A Deny for everyone except the API role must exist."
  }
  assert {
    condition     = strcontains(aws_sqs_queue_policy.this.policy, "aws:SecureTransport")
    error_message = "The queue must deny non-TLS access."
  }
}

run "only_the_execution_role_can_read_the_bookmaker_secret_prefix" {
  assert {
    condition = length([
      for s in jsondecode(aws_iam_role_policy.this.policy).Statement :
      s if contains(s.Action, "secretsmanager:GetSecretValue") && s.Effect == "Allow"
    ]) == 1
    error_message = "Exactly one statement grants secret reads to the execution role."
  }
  assert {
    condition = alltrue([
      for s in jsondecode(aws_iam_role_policy.this.policy).Statement :
      endswith(s.Resource, "secret:bet-ai/dev/bookmaker/*")
      if contains(s.Action, "secretsmanager:GetSecretValue")
    ])
    error_message = "Secret reads are limited to bet-ai/<stage>/bookmaker/*."
  }
  assert {
    condition     = output.bookmaker_secret_prefix == "bet-ai/dev/bookmaker/"
    error_message = "The bookmaker prefix must follow bet-ai/<stage>/bookmaker/."
  }
  assert {
    condition = length([
      for s in jsondecode(aws_kms_key.bookmaker.policy).Statement :
      s if s.Effect == "Deny" && s.Action == ["kms:Decrypt"] && try(s.Condition.ArnNotEquals["aws:PrincipalArn"], "") == "arn:aws:iam::123456789012:role/bet-ai-dev-execution"
    ]) == 1
    error_message = "The bookmaker KMS key must deny Decrypt to everyone except the execution role."
  }
  assert {
    condition     = aws_iam_role.this.name == "bet-ai-dev-execution"
    error_message = "The role name must match the ARN used in the key policy."
  }
  assert {
    condition     = strcontains(aws_iam_role.this.assume_role_policy, "lambda.amazonaws.com")
    error_message = "Only Lambda may assume the execution role."
  }
}

run "lambda_is_separate_python_arm64_with_reserved_concurrency_one" {
  assert {
    condition     = aws_lambda_function.this.runtime == "python3.13" && one(aws_lambda_function.this.architectures) == "arm64"
    error_message = "Execution runs on python3.13 arm64."
  }
  assert {
    condition     = aws_lambda_function.this.reserved_concurrent_executions == 1
    error_message = "Reserved concurrency must be 1."
  }
  assert {
    condition     = aws_lambda_event_source_mapping.this.batch_size == 1 && contains(aws_lambda_event_source_mapping.this.function_response_types, "ReportBatchItemFailures")
    error_message = "One message per invocation with partial failure reporting."
  }
  assert {
    condition     = aws_lambda_function.this.handler == "index.handler"
    error_message = "Without a zip the placeholder handler is used."
  }
  assert {
    condition     = aws_lambda_function.this.environment[0].variables["BOOKMAKER_SECRET_PREFIX"] == "bet-ai/dev/bookmaker/" && !contains(keys(aws_lambda_function.this.environment[0].variables), "DB_PASSWORD")
    error_message = "The prefix is passed, no password is."
  }
  assert {
    condition     = length([for s in jsondecode(aws_iam_role_policy.this.policy).Statement : s if contains(s.Action, "rds-db:connect")]) == 1
    error_message = "The execution role logs in to the database with IAM auth."
  }
}
