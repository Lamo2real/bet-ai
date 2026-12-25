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
  db_cluster_id            = "bet-ai-dev"
  monthly_budget_usd       = 50
  reconcile_log_group_name = "/aws/lambda/bet-ai-dev-reconcile"
  api_log_group_name       = "/aws/lambda/bet-ai-dev-api"
  database_can_pause       = true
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
    condition = anytrue([
      for q in aws_cloudwatch_metric_alarm.api_5xx.metric_query :
      q.id == "errors" && anytrue([for metric in q.metric : metric.metric_name == "5xx" && metric.namespace == "AWS/ApiGateway" && metric.stat == "Sum"])
    ])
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

run "a_waking_database_is_not_counted_as_an_api_error" {
  assert {
    condition = (
      aws_cloudwatch_log_metric_filter.database_waking.log_group_name == "/aws/lambda/bet-ai-dev-api" &&
      aws_cloudwatch_log_metric_filter.database_waking.pattern == "{ $.logger = \"betai.api\" && $.message = \"database waking: *\" }" &&
      aws_cloudwatch_log_metric_filter.database_waking.metric_transformation[0].value == "1" &&
      aws_cloudwatch_log_metric_filter.database_waking.metric_transformation[0].default_value == "0" &&
      aws_cloudwatch_log_metric_filter.database_waking.metric_transformation[0].namespace == "bet-ai/dev/api"
    )
    error_message = "Each 'database waking' line of the API counts as one."
  }
  assert {
    condition = (
      [for q in aws_cloudwatch_metric_alarm.api_5xx.metric_query : q.expression if q.return_data == true] == ["FILL(errors, 0) - FILL(waking, 0)"] &&
      aws_cloudwatch_metric_alarm.api_5xx.threshold == 1 &&
      aws_cloudwatch_metric_alarm.api_5xx.evaluation_periods == 3 &&
      aws_cloudwatch_metric_alarm.api_5xx.datapoints_to_alarm == 1 &&
      aws_cloudwatch_metric_alarm.api_5xx.comparison_operator == "GreaterThanOrEqualToThreshold"
    )
    error_message = "The alarm watches 5xx minus the waking answers, and one real error still fires it."
  }
  assert {
    condition = anytrue([
      for q in aws_cloudwatch_metric_alarm.api_5xx.metric_query :
      q.id == "waking" && anytrue([for metric in q.metric : metric.metric_name == "DatabaseWakingResponses" && metric.namespace == "bet-ai/dev/api" && metric.stat == "Sum"])
    ])
    error_message = "The subtracted metric is the one the log filter writes."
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

run "stuck_bet_metrics_come_from_the_reconcile_log_lines" {
  assert {
    condition = alltrue([
      for f in [aws_cloudwatch_log_metric_filter.unknown_intents, aws_cloudwatch_log_metric_filter.oldest_unknown_minutes] :
      f.log_group_name == "/aws/lambda/bet-ai-dev-reconcile" && f.pattern == "{ $.betaiMetric = \"stuck_bets\" }"
    ])
    error_message = "Both metric filters read the reconcile job's 'stuck bet check' lines and nothing else."
  }
  assert {
    condition = (
      aws_cloudwatch_log_metric_filter.unknown_intents.metric_transformation[0].name == "UnknownIntents" &&
      aws_cloudwatch_log_metric_filter.unknown_intents.metric_transformation[0].value == "$.unknownIntents" &&
      aws_cloudwatch_log_metric_filter.oldest_unknown_minutes.metric_transformation[0].name == "OldestUnknownIntentMinutes" &&
      aws_cloudwatch_log_metric_filter.oldest_unknown_minutes.metric_transformation[0].value == "$.oldestUnknownMinutes"
    )
    error_message = "The metric values are the JSON fields the job writes (unknownIntents, oldestUnknownMinutes)."
  }
  assert {
    condition = alltrue([
      for f in [aws_cloudwatch_log_metric_filter.unknown_intents, aws_cloudwatch_log_metric_filter.oldest_unknown_minutes] :
      f.metric_transformation[0].namespace == "bet-ai/dev/reconcile"
    ])
    error_message = "The stuck bet metrics live in the stage's own namespace."
  }
}

run "stuck_bet_alarm_fires_after_30_minutes_and_goes_to_the_alarm_topic" {
  assert {
    condition = (
      aws_cloudwatch_metric_alarm.stuck_bet.alarm_name == "bet-ai-dev-stuck-bet" &&
      aws_cloudwatch_metric_alarm.stuck_bet.namespace == "bet-ai/dev/reconcile" &&
      aws_cloudwatch_metric_alarm.stuck_bet.metric_name == "OldestUnknownIntentMinutes" &&
      aws_cloudwatch_metric_alarm.stuck_bet.statistic == "Maximum"
    )
    error_message = "The stuck bet alarm watches the age of the oldest unclear bet."
  }
  assert {
    condition     = aws_cloudwatch_metric_alarm.stuck_bet.threshold == 30 && aws_cloudwatch_metric_alarm.stuck_bet.comparison_operator == "GreaterThanThreshold"
    error_message = "Default: fire when a bet has been unclear for more than 30 minutes."
  }
  assert {
    condition     = aws_cloudwatch_metric_alarm.stuck_bet.treat_missing_data == "missing"
    error_message = "A period without a line (failed, late or skipped run) keeps the last state and never clears a firing alarm."
  }
  assert {
    condition = (
      aws_cloudwatch_metric_alarm.stuck_bet.period == 300 &&
      aws_cloudwatch_metric_alarm.stuck_bet.evaluation_periods == 3 &&
      aws_cloudwatch_metric_alarm.stuck_bet.datapoints_to_alarm == 1
    )
    error_message = "One breaching run in the last 15 minutes fires the alarm, so a late run cannot flip it to OK."
  }
  assert {
    condition     = toset(aws_cloudwatch_metric_alarm.stuck_bet.alarm_actions) == toset([aws_sns_topic.alarms.arn]) && toset(aws_cloudwatch_metric_alarm.stuck_bet.ok_actions) == toset([aws_sns_topic.alarms.arn])
    error_message = "The stuck bet alarm and its recovery go to the existing alarm topic."
  }
  assert {
    condition     = contains(output.alarm_names, "bet-ai-dev-stuck-bet") && output.stuck_bet_alarm_name == "bet-ai-dev-stuck-bet"
    error_message = "The stuck bet alarm is listed with the other alarms."
  }
}

run "stuck_bet_threshold_is_configurable" {
  variables {
    stuck_bet_alarm_minutes = 60
  }
  assert {
    condition     = aws_cloudwatch_metric_alarm.stuck_bet.threshold == 60
    error_message = "stuck_bet_alarm_minutes sets the threshold."
  }
}

run "stuck_bet_threshold_below_10_minutes_is_rejected" {
  command = plan
  variables {
    stuck_bet_alarm_minutes = 5
  }
  expect_failures = [var.stuck_bet_alarm_minutes]
}

run "stuck_bet_evaluation_window_is_configurable" {
  variables {
    stuck_bet_evaluation_periods = 12
  }
  assert {
    condition     = aws_cloudwatch_metric_alarm.stuck_bet.evaluation_periods == 12 && aws_cloudwatch_metric_alarm.stuck_bet.datapoints_to_alarm == 1
    error_message = "stuck_bet_evaluation_periods widens the window for a slower reconcile schedule."
  }
}

run "stuck_bet_single_period_window_is_rejected" {
  command = plan
  variables {
    stuck_bet_evaluation_periods = 1
  }
  expect_failures = [var.stuck_bet_evaluation_periods]
}

run "a_database_that_never_pauses_has_no_planned_errors" {
  variables {
    database_can_pause = false
  }
  assert {
    condition     = [for q in aws_cloudwatch_metric_alarm.api_5xx.metric_query : q.expression if q.return_data == true] == ["FILL(errors, 0)"]
    error_message = "Every 5xx counts when the database never pauses."
  }
}

run "a_database_that_stays_unreachable_raises_an_alarm" {
  assert {
    condition = (
      aws_cloudwatch_metric_alarm.database_unreachable.metric_name == "DatabaseWakingResponses" &&
      aws_cloudwatch_metric_alarm.database_unreachable.namespace == "bet-ai/dev/api" &&
      aws_cloudwatch_metric_alarm.database_unreachable.evaluation_periods == 3 &&
      aws_cloudwatch_metric_alarm.database_unreachable.threshold == 1 &&
      length(aws_cloudwatch_metric_alarm.database_unreachable.alarm_actions) == 1
    )
    error_message = "Three periods of 'waking' in a row are an outage, not a pause."
  }
}
