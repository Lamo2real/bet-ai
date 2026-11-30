variable "stage" {
  description = "Stage name (dev, test or prod)."
  type        = string
}

variable "subnet_ids" {
  description = "Subnets for the worker Lambda."
  type        = list(string)
}

variable "security_group_id" {
  description = "Worker Lambda security group (from the network module)."
  type        = string
}

variable "queue_kms_key_arn" {
  description = "KMS key used to encrypt the ingestion dead-letter queue."
  type        = string
}

variable "zip_path" {
  description = "Path to the worker zip. Empty or missing means the do-nothing placeholder (Stage 1)."
  type        = string
  default     = ""
}

variable "handler" {
  description = "Python handler of the worker inside the zip (Stage 2)."
  type        = string
  default     = "betai.ingestion.lambda_handler.handler"
}

variable "schedules_enabled" {
  description = "Stage 2 switch. Schedules are created DISABLED and stay disabled unless this is true."
  type        = bool
  default     = false
}

variable "schedules" {
  description = "Ingestion jobs keyed by name, with their schedule expressions."
  type = map(object({
    expression  = string
    description = string
  }))
  default = {
    fixtures = { expression = "rate(6 hours)", description = "Refresh fixtures" }
    lineups  = { expression = "rate(15 minutes)", description = "Check for confirmed lineups" }
    odds     = { expression = "rate(5 minutes)", description = "Refresh player-prop odds" }
  }
}

variable "log_retention_days" {
  description = "CloudWatch log retention."
  type        = number
  default     = 7
}
