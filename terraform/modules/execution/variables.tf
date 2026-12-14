variable "stage" {
  description = "Stage name (dev, test or prod)."
  type        = string
}

variable "region" {
  description = "AWS region."
  type        = string
}

variable "subnet_ids" {
  description = "Subnets for the execution Lambda."
  type        = list(string)
}

variable "security_group_id" {
  description = "Execution Lambda security group (from the network module)."
  type        = string
}

variable "api_role_arn" {
  description = "ARN of the API Lambda role. It is the ONLY principal allowed to send messages to the execution queue. Passed in as a deterministic ARN built from the role name, which avoids a dependency cycle with the api module."
  type        = string
}

variable "zip_path" {
  description = "Path to the backend zip (backend/dist/api.zip). A harmless placeholder that fails every message is used when the file does not exist yet."
  type        = string
}

variable "handler" {
  description = "Python handler of the execution service inside the zip."
  type        = string
  default     = "betai.execution.lambda_handler.handler"
}

variable "memory_mb" {
  description = "Execution Lambda memory."
  type        = number
  default     = 512
}

variable "timeout_seconds" {
  description = "Execution Lambda timeout. The queue visibility timeout is 6 times this value."
  type        = number
  default     = 30
}

variable "reserved_concurrency" {
  description = "Reserved concurrency of the execution Lambda, also the queue's maximum_concurrency. At least 2 (the AWS minimum for maximum_concurrency). Duplicate safety comes from the submit claim and the per-user lock."
  type        = number
  default     = 2

  validation {
    condition     = var.reserved_concurrency >= 2 && var.reserved_concurrency <= 10
    error_message = "reserved_concurrency must be between 2 and 10 (maximum_concurrency of an SQS event source is at least 2)."
  }
}

variable "db_host" {
  description = "Aurora writer endpoint."
  type        = string
}

variable "db_name" {
  description = "Database name."
  type        = string
}

variable "db_user" {
  description = "PostgreSQL user (IAM authentication) for the execution service."
  type        = string
  default     = "betai_execution"
}

variable "db_cluster_resource_id" {
  description = "Aurora cluster resource id for the rds-db:connect ARN."
  type        = string
}

variable "log_retention_days" {
  description = "CloudWatch log retention."
  type        = number
  default     = 7
}

variable "protect_data" {
  description = "Prod: long KMS deletion window."
  type        = bool
  default     = false
}

variable "log_level" {
  description = "LOG_LEVEL environment variable."
  type        = string
  default     = "INFO"
}

variable "reconcile_handler" {
  description = "Python handler of the scheduled reconciliation job inside the zip."
  type        = string
  default     = "betai.services.reconcile_job.handler"
}

variable "reconcile_schedule_enabled" {
  description = "Switch for the reconciliation schedule. The schedule is created DISABLED; the owner enables it."
  type        = bool
  default     = false
}

variable "reconcile_schedule_expression" {
  description = "EventBridge Scheduler expression for the reconciliation job."
  type        = string
  default     = "rate(5 minutes)"

  validation {
    condition     = can(regex("^(rate|cron)\\(.+\\)$", var.reconcile_schedule_expression))
    error_message = "Use a rate(...) or cron(...) expression."
  }
}

variable "reconcile_timeout_seconds" {
  description = "Reconciliation Lambda timeout."
  type        = number
  default     = 120
}

variable "reconcile_batch_limit" {
  description = "At most this many unclear intents are checked per run (oldest first)."
  type        = number
  default     = 200

  validation {
    condition     = var.reconcile_batch_limit >= 1 && var.reconcile_batch_limit <= 1000
    error_message = "reconcile_batch_limit must be between 1 and 1000."
  }
}
