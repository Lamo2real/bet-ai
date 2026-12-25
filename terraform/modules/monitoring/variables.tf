variable "stage" {
  description = "Stage name (dev, test or prod)."
  type        = string
}

variable "api_id" {
  description = "HTTP API id."
  type        = string
}

variable "lambda_function_names" {
  description = "Lambda function names to alarm on, keyed by a static label (api, execution, worker)."
  type        = map(string)
}

variable "dead_letter_queue_names" {
  description = "Dead-letter queue names, keyed by a static label (execution, ingestion)."
  type        = map(string)
}

variable "db_cluster_id" {
  description = "Aurora cluster identifier."
  type        = string
}

variable "alarm_email" {
  description = "Optional email for alarms and budget alerts. The recipient must confirm the SNS subscription. Empty means no email."
  type        = string
  default     = ""
}

variable "monthly_budget_usd" {
  description = "Monthly AWS Budgets amount in USD."
  type        = number

  validation {
    condition     = var.monthly_budget_usd > 0
    error_message = "monthly_budget_usd must be a positive number."
  }
}

variable "acu_utilization_threshold" {
  description = "Alarm when Aurora capacity utilization (percent of max ACU) stays above this for 15 minutes."
  type        = number
  default     = 90
}

variable "api_log_group_name" {
  description = "Log group of the API Lambda. Its 'database waking' lines are taken off the 5xx count."
  type        = string
}

variable "reconcile_log_group_name" {
  description = "Log group of the reconciliation job. Its 'stuck bet check' lines feed the UnknownIntents and OldestUnknownIntentMinutes metrics."
  type        = string
}

variable "stuck_bet_alarm_minutes" {
  description = "Alarm when a bet intent has stayed SUBMISSION_UNKNOWN (unclear) for longer than this many minutes."
  type        = number
  default     = 30

  validation {
    condition     = var.stuck_bet_alarm_minutes >= 10 && var.stuck_bet_alarm_minutes <= 1440
    error_message = "stuck_bet_alarm_minutes must be between 10 and 1440 (one day)."
  }
}

variable "stuck_bet_evaluation_periods" {
  description = "Number of 5 minute periods the stuck bet alarm looks back over (1 breaching run in them fires it). Must cover at least one reconciliation run: keep periods x 5 minutes at or above the reconcile schedule interval."
  type        = number
  default     = 3

  validation {
    condition     = var.stuck_bet_evaluation_periods >= 2 && var.stuck_bet_evaluation_periods <= 288
    error_message = "stuck_bet_evaluation_periods must be between 2 and 288 (one day of 5 minute periods)."
  }
}

variable "database_can_pause" {
  description = "True when Aurora scales to zero (min_capacity 0). Only then is a 'database waking' 503 planned and left out of the API 5xx alarm."
  type        = bool
}
