variable "stage" {
  description = "Stage name: dev, test or prod."
  type        = string
}

variable "region" {
  description = "AWS region."
  type        = string
}

variable "api_role_arn" {
  description = "ARN of the API Lambda role: the only principal that may send to the AI queue."
  type        = string
}

variable "queue_kms_key_arn" {
  description = "KMS key that encrypts the SQS queues (from the execution module)."
  type        = string
}

variable "bookmaker_secret_prefix" {
  description = "Bookmaker secret name prefix. The analyst role gets an explicit Deny on it."
  type        = string
}

variable "zip_path" {
  description = "Path to backend/dist/api.zip. Without it a placeholder is deployed that answers nothing."
  type        = string
}

variable "memory_mb" {
  description = "Analyst Lambda memory."
  type        = number
  default     = 512
}

variable "timeout_seconds" {
  description = "Analyst Lambda timeout. The model clients use 50 s with one retry, so 120 s leaves room."
  type        = number
  default     = 120
}

variable "max_concurrency" {
  description = "Most analyst invocations at once (SQS event source maximum_concurrency, 2 is the AWS minimum)."
  type        = number
  default     = 2
}

variable "log_retention_days" {
  description = "CloudWatch log retention."
  type        = number
  default     = 7
}

variable "protect_data" {
  description = "True in prod: secrets get a 30 day recovery window instead of 7."
  type        = bool
  default     = false
}
