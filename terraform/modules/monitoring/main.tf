data "aws_caller_identity" "current" {}

locals {
  name       = "bet-ai-${var.stage}"
  account_id = data.aws_caller_identity.current.account_id
  has_email  = var.alarm_email != ""

  api_namespace = "bet-ai/${var.stage}/api"
}

# ---------- SNS topic ----------
resource "aws_sns_topic" "alarms" {
  name         = "${local.name}-alarms"
  display_name = "bet-ai ${var.stage} alarms"
}

resource "aws_sns_topic_policy" "alarms" {
  arn = aws_sns_topic.alarms.arn
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "DenyInsecureTransport"
        Effect    = "Deny"
        Principal = "*"
        Action    = "sns:Publish"
        Resource  = aws_sns_topic.alarms.arn
        Condition = { Bool = { "aws:SecureTransport" = "false" } }
      },
      {
        Sid       = "AllowCloudWatchAlarms"
        Effect    = "Allow"
        Principal = { Service = "cloudwatch.amazonaws.com" }
        Action    = "sns:Publish"
        Resource  = aws_sns_topic.alarms.arn
        Condition = { StringEquals = { "aws:SourceAccount" = local.account_id } }
      },
      {
        # Let AWS Budgets publish to the topic, but only for this account.
        Sid       = "AllowBudgetsPublish"
        Effect    = "Allow"
        Principal = { Service = "budgets.amazonaws.com" }
        Action    = "sns:Publish"
        Resource  = aws_sns_topic.alarms.arn
        Condition = { StringEquals = { "aws:SourceAccount" = local.account_id } }
      },
    ]
  })
}

resource "aws_sns_topic_subscription" "email" {
  count = local.has_email ? 1 : 0

  topic_arn = aws_sns_topic.alarms.arn
  protocol  = "email"
  endpoint  = var.alarm_email
}

# ---------- Alarms ----------
# A 503 DATABASE_WAKING is on purpose (the database resumes after an idle pause) and must not say
# "something is broken". The API's exception handler logs exactly one "database waking: ..." line per
# such answer (backend/src/betai/api/errors.py), so that line is what gets subtracted from the 5xx count.
# Not the "answering DATABASE_WAKING" line of betai/db/waking.py: it is also written for requests that
# are not a gateway 5xx (the deploy's migrate and seed invokes), which would hide a real error.
# /v1/health writes the same line for its own waking 503 (backend/src/betai/api/routes/read.py).
resource "aws_cloudwatch_log_metric_filter" "database_waking" {
  name           = "${local.name}-database-waking"
  log_group_name = var.api_log_group_name
  pattern        = "{ $.logger = \"betai.api\" && $.message = \"database waking: *\" }"

  metric_transformation {
    name      = "DatabaseWakingResponses"
    namespace = local.api_namespace
    value     = "1"
    unit      = "Count"
    # Publish 0 while the API logs without matching, so the alarm's subtraction has a series to use.
    default_value = "0"
  }
}

resource "aws_cloudwatch_metric_alarm" "api_5xx" {
  alarm_name        = "${local.name}-api-5xx"
  alarm_description = var.database_can_pause ? "The API returned server errors (5xx) other than the planned 'database is waking up' answer. Something is broken on the server side." : "The API returned server errors (5xx). Something is broken on the server side."
  # One breaching period of the last three. With FILL, a metric that arrives late reads as 0 in the
  # newest period, so a single period alarm could miss a real error (AWS metric math docs, FILL).
  evaluation_periods  = 3
  datapoints_to_alarm = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alarms.arn]
  ok_actions          = [aws_sns_topic.alarms.arn]

  metric_query {
    id          = "real_errors"
    expression  = var.database_can_pause ? "FILL(errors, 0) - FILL(waking, 0)" : "FILL(errors, 0)"
    label       = var.database_can_pause ? "5xx without database waking" : "5xx"
    return_data = true
  }

  metric_query {
    id = "errors"

    metric {
      namespace   = "AWS/ApiGateway"
      metric_name = "5xx"
      dimensions  = { ApiId = var.api_id }
      stat        = "Sum"
      period      = 300
    }
  }

  metric_query {
    id = "waking"

    metric {
      namespace   = local.api_namespace
      metric_name = "DatabaseWakingResponses"
      stat        = "Sum"
      period      = 300
    }
  }

  depends_on = [aws_cloudwatch_log_metric_filter.database_waking]
}

# A paused database is back within a minute. One that cannot be reached (network, stopped cluster, too many
# connections) gives the same "waking" answer, which the alarm above leaves out: this one catches it.
resource "aws_cloudwatch_metric_alarm" "database_unreachable" {
  alarm_name          = "${local.name}-database-unreachable"
  alarm_description   = "The database has not answered for 15 minutes. Every page shows 'waking up' and nothing works."
  namespace           = local.api_namespace
  metric_name         = "DatabaseWakingResponses"
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 3
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alarms.arn]
  ok_actions          = [aws_sns_topic.alarms.arn]

  depends_on = [aws_cloudwatch_log_metric_filter.database_waking]
}

resource "aws_cloudwatch_metric_alarm" "lambda_errors" {
  for_each = var.lambda_function_names

  alarm_name          = "${local.name}-${each.key}-lambda-errors"
  alarm_description   = "The ${each.key} Lambda threw errors."
  namespace           = "AWS/Lambda"
  metric_name         = "Errors"
  dimensions          = { FunctionName = each.value }
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alarms.arn]
  ok_actions          = [aws_sns_topic.alarms.arn]
}

resource "aws_cloudwatch_metric_alarm" "dlq_depth" {
  for_each = var.dead_letter_queue_names

  alarm_name          = "${local.name}-${each.key}-dlq-depth"
  alarm_description   = "A message is waiting in the ${each.key} dead-letter queue. A person must look at it (for bets: reconcile before doing anything else)."
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateNumberOfMessagesVisible"
  dimensions          = { QueueName = each.value }
  statistic           = "Maximum"
  period              = 60
  evaluation_periods  = 1
  threshold           = 0
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alarms.arn]
  ok_actions          = [aws_sns_topic.alarms.arn]
}

resource "aws_cloudwatch_metric_alarm" "db_capacity" {
  alarm_name          = "${local.name}-db-capacity"
  alarm_description   = "Aurora capacity utilization stayed above ${var.acu_utilization_threshold}% of the maximum for 15 minutes. Raise max_capacity or look for a slow query."
  namespace           = "AWS/RDS"
  metric_name         = "ACUUtilization"
  dimensions          = { DBClusterIdentifier = var.db_cluster_id }
  statistic           = "Average"
  period              = 300
  evaluation_periods  = 3
  threshold           = var.acu_utilization_threshold
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "missing"
  alarm_actions       = [aws_sns_topic.alarms.arn]
  ok_actions          = [aws_sns_topic.alarms.arn]
}

resource "aws_cloudwatch_metric_alarm" "db_cpu" {
  alarm_name          = "${local.name}-db-cpu"
  alarm_description   = "The database CPU stayed above 80% for 15 minutes."
  namespace           = "AWS/RDS"
  metric_name         = "CPUUtilization"
  dimensions          = { DBClusterIdentifier = var.db_cluster_id }
  statistic           = "Average"
  period              = 300
  evaluation_periods  = 3
  threshold           = 80
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "missing"
  alarm_actions       = [aws_sns_topic.alarms.arn]
  ok_actions          = [aws_sns_topic.alarms.arn]
}

# ---------- Stuck bets (SUBMISSION_UNKNOWN) ----------
# The reconciliation job logs one "stuck bet check" line per run with two numbers as JSON fields
# (betaiMetric = "stuck_bets", unknownIntents, oldestUnknownMinutes). These metric filters turn them
# into custom metrics without any AWS API call from the code. The line carries counts only.
locals {
  stuck_namespace = "bet-ai/${var.stage}/reconcile"
  stuck_pattern   = "{ $.betaiMetric = \"stuck_bets\" }"
}

resource "aws_cloudwatch_log_metric_filter" "unknown_intents" {
  name           = "${local.name}-unknown-intents"
  log_group_name = var.reconcile_log_group_name
  pattern        = local.stuck_pattern

  metric_transformation {
    name      = "UnknownIntents"
    namespace = local.stuck_namespace
    value     = "$.unknownIntents"
    unit      = "Count"
  }
}

resource "aws_cloudwatch_log_metric_filter" "oldest_unknown_minutes" {
  name           = "${local.name}-oldest-unknown-minutes"
  log_group_name = var.reconcile_log_group_name
  pattern        = local.stuck_pattern

  metric_transformation {
    name      = "OldestUnknownIntentMinutes"
    namespace = local.stuck_namespace
    value     = "$.oldestUnknownMinutes"
    unit      = "None"
  }
}

resource "aws_cloudwatch_metric_alarm" "stuck_bet" {
  alarm_name        = "${local.name}-stuck-bet"
  alarm_description = "A bet has been unclear (SUBMISSION_UNKNOWN) for more than ${var.stuck_bet_alarm_minutes} minutes. New bets on that tip stay blocked. Follow docs/OPERATIONS.md (stuck bet alarm)."
  namespace         = local.stuck_namespace
  metric_name       = "OldestUnknownIntentMinutes"
  statistic         = "Maximum"
  period            = 300
  # Look at the last 3 periods (15 minutes) and fire on 1 breaching run, so a run that lands in the
  # next period (start time drift, cold start, Aurora resuming) or one skipped invocation cannot flip
  # a firing alarm to OK.
  evaluation_periods  = var.stuck_bet_evaluation_periods
  datapoints_to_alarm = 1
  threshold           = var.stuck_bet_alarm_minutes
  comparison_operator = "GreaterThanThreshold"
  # "missing" keeps the last state when there is no line: a run that failed, timed out or could not
  # count the bets writes no line and must never clear the alarm. Only a real line with a value at or
  # below the threshold (the job writes 0 when nothing is unclear) moves it back to OK. With the
  # schedule disabled there is never data, so the alarm stays INSUFFICIENT_DATA (no notification);
  # the Lambda errors alarm covers failed runs.
  treat_missing_data = "missing"
  alarm_actions      = [aws_sns_topic.alarms.arn]
  ok_actions         = [aws_sns_topic.alarms.arn]

  depends_on = [aws_cloudwatch_log_metric_filter.oldest_unknown_minutes]
}

# ---------- AWS Budgets ----------
# Note: a budget without cost filters covers the WHOLE account. See docs/COST_ESTIMATE.md.
resource "aws_budgets_budget" "monthly" {
  name         = "${local.name}-monthly"
  budget_type  = "COST"
  time_unit    = "MONTHLY"
  limit_amount = tostring(var.monthly_budget_usd)
  limit_unit   = "USD"

  dynamic "notification" {
    for_each = [
      { threshold = 50, type = "ACTUAL" },
      { threshold = 80, type = "ACTUAL" },
      { threshold = 100, type = "ACTUAL" },
      { threshold = 100, type = "FORECASTED" },
    ]

    content {
      comparison_operator        = "GREATER_THAN"
      threshold                  = notification.value.threshold
      threshold_type             = "PERCENTAGE"
      notification_type          = notification.value.type
      subscriber_sns_topic_arns  = [aws_sns_topic.alarms.arn]
      subscriber_email_addresses = local.has_email ? [var.alarm_email] : []
    }
  }

  # The SNS topic policy must exist before Budgets validates the subscriber.
  depends_on = [aws_sns_topic_policy.alarms]
}
