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
