variable "region" {
  description = "AWS region for the state bucket."
  type        = string
  default     = "eu-north-1"
}

variable "state_bucket_name" {
  description = "Globally unique S3 bucket name for Terraform state. Empty means bet-ai-tfstate-<account id>."
  type        = string
  default     = ""
}

variable "create_lock_table" {
  description = "Also create the legacy DynamoDB lock table. The env roots use S3 native lockfile locking (use_lockfile), so the table is only for older Terraform versions."
  type        = bool
  default     = true
}

variable "lock_table_name" {
  description = "DynamoDB lock table name."
  type        = string
  default     = "bet-ai-tfstate-lock"
}
