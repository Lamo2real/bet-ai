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
  stage             = "dev"
  subnet_ids        = ["subnet-aaaa1111", "subnet-bbbb2222"]
  security_group_id = "sg-work0000000000000"
  queue_kms_key_arn = "arn:aws:kms:eu-north-1:123456789012:key/11111111-2222-3333-4444-555555555555"
}

run "ingestion_schedules_are_created_disabled" {
  assert {
    condition     = length(aws_scheduler_schedule.this) == 3 && alltrue([for s in aws_scheduler_schedule.this : s.state == "DISABLED"])
    error_message = "All three schedules must be DISABLED."
  }
  assert {
    condition     = toset(keys(aws_scheduler_schedule.this)) == toset(["fixtures", "lineups", "odds"])
    error_message = "Schedules: fixtures, lineups, odds."
  }
  assert {
    condition     = alltrue([for s in aws_scheduler_schedule.this : one(s.target).dead_letter_config != null && one(s.target).arn == aws_lambda_function.worker.arn])
    error_message = "Schedules target the worker Lambda and have a DLQ."
  }
}

run "stage_2_switch_enables_schedules" {
  variables {
    schedules_enabled = true
  }
  assert {
    condition     = alltrue([for s in aws_scheduler_schedule.this : s.state == "ENABLED"])
    error_message = "schedules_enabled turns them on."
  }
}

run "worker_is_a_placeholder_with_no_secret_access" {
  assert {
    condition     = aws_lambda_function.worker.handler == "index.handler" && one(aws_lambda_function.worker.architectures) == "arm64" && aws_lambda_function.worker.runtime == "python3.13"
    error_message = "Placeholder worker on python3.13 arm64."
  }
  assert {
    condition     = !strcontains(aws_iam_role_policy.scheduler.policy, "secretsmanager") && !strcontains(aws_iam_role_policy.scheduler.policy, "rds-db")
    error_message = "The scheduler role must not touch secrets or the database."
  }
  assert {
    condition     = strcontains(aws_sqs_queue_policy.dlq.policy, "aws:SecureTransport")
    error_message = "The DLQ is TLS only."
  }
}
