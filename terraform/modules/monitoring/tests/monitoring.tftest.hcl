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

variables {
  stage  = "dev"
  api_id = "abc123"
  lambda_function_names = {
    api       = "bet-ai-dev-api"
    execution = "bet-ai-dev-execution"
    worker    = "bet-ai-dev-ingestion-worker"
  }
  dead_letter_queue_names = {
    execution = "bet-ai-dev-execution-dlq"
    ingestion = "bet-ai-dev-ingestion-dlq"
  }
  db_cluster_id      = "bet-ai-dev"
  monthly_budget_usd = 50
}

run "budget_exists_with_50_80_and_100_percent_notifications" {
  assert {
    condition     = aws_budgets_budget.monthly.limit_amount == "50" && aws_budgets_budget.monthly.limit_unit == "USD" && aws_budgets_budget.monthly.time_unit == "MONTHLY"
    error_message = "A monthly USD budget must exist."
  }
  assert {
    condition     = toset([for n in aws_budgets_budget.monthly.notification : n.threshold]) == toset([50, 80, 100])
    error_message = "Notifications at 50, 80 and 100 percent."
  }
  assert {
    condition     = alltrue([for n in aws_budgets_budget.monthly.notification : n.threshold_type == "PERCENTAGE" && length(n.subscriber_sns_topic_arns) == 1])
    error_message = "Every notification goes to the SNS topic."
  }
  assert {
    condition     = length([for n in aws_budgets_budget.monthly.notification : n if n.notification_type == "FORECASTED"]) == 1
    error_message = "One forecast notification."
  }
}

run "alarms_cover_api_lambdas_dlqs_and_aurora" {
  assert {
    condition     = aws_cloudwatch_metric_alarm.api_5xx.metric_name == "5xx" && aws_cloudwatch_metric_alarm.api_5xx.namespace == "AWS/ApiGateway"
    error_message = "API 5xx alarm."
  }
  assert {
    condition     = toset(keys(aws_cloudwatch_metric_alarm.lambda_errors)) == toset(["api", "execution", "worker"])
    error_message = "A Lambda errors alarm per function."
  }
  assert {
    condition     = toset(keys(aws_cloudwatch_metric_alarm.dlq_depth)) == toset(["execution", "ingestion"]) && alltrue([for a in aws_cloudwatch_metric_alarm.dlq_depth : a.threshold == 0 && a.comparison_operator == "GreaterThanThreshold"])
    error_message = "A DLQ depth alarm fires on any message."
  }
  assert {
    condition     = aws_cloudwatch_metric_alarm.db_capacity.metric_name == "ACUUtilization"
    error_message = "Aurora capacity alarm."
  }
}

run "topic_is_tls_only_and_email_is_optional" {
  assert {
    condition     = strcontains(aws_sns_topic_policy.alarms.policy, "aws:SecureTransport") && strcontains(aws_sns_topic_policy.alarms.policy, "budgets.amazonaws.com")
    error_message = "The topic denies non-TLS and lets Budgets publish."
  }
  assert {
    condition     = length(aws_sns_topic_subscription.email) == 0
    error_message = "No email subscription without alarm_email."
  }
}

run "email_subscription_is_created_when_given" {
  variables {
    alarm_email = "owner@example.com"
  }
  assert {
    condition     = length(aws_sns_topic_subscription.email) == 1
    error_message = "An email subscription must be created."
  }
}
