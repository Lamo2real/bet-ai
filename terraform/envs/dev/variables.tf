variable "region" {
  description = "AWS region."
  type        = string
  default     = "eu-north-1"
}

variable "cognito_domain_prefix" {
  description = "Cognito hosted domain prefix. Must be unique per AWS region. Null uses the stage default."
  type        = string
  default     = null
}

variable "alarm_email" {
  description = "Optional email for alarms and budget alerts (must confirm the SNS subscription)."
  type        = string
  default     = ""
}

variable "monthly_budget_usd" {
  description = "Monthly AWS Budgets amount in USD. Null uses the stage default."
  type        = number
  default     = null
}

variable "nat_gateway_count" {
  description = "NAT gateways (0, 1 or 2). Null uses the stage default."
  type        = number
  default     = null
}

variable "api_zip_path" {
  description = "Backend zip built by backend/scripts/build_lambda.py. Relative paths are relative to the folder where terraform runs (this folder). A placeholder is deployed when the file does not exist."
  type        = string
  default     = "../../../backend/dist/api.zip"
}

variable "worker_zip_path" {
  description = "Ingestion worker zip (Stage 2). Empty means the placeholder."
  type        = string
  default     = ""
}

variable "web_domain_name" {
  description = "Optional custom domain for the web app."
  type        = string
  default     = ""
}

variable "web_certificate_arn" {
  description = "ACM certificate ARN in us-east-1 for web_domain_name."
  type        = string
  default     = ""
}

variable "api_connect_origin" {
  description = "Exact API origin for the CSP connect-src. Set to the dev API after the first apply (2026-12-15), so the CSP no longer allows every API Gateway in the region. Empty falls back to the regional wildcard."
  type        = string
  default     = "https://7bie4iztb7.execute-api.eu-north-1.amazonaws.com"
}

variable "ingestion_schedules_enabled" {
  description = "Stage 2 switch. Schedules are created DISABLED."
  type        = bool
  default     = false
}

variable "reconcile_schedule_enabled" {
  description = "Switch for the scheduled reconciliation of unclear bets. Created DISABLED; the owner enables it."
  type        = bool
  default     = false
}

variable "waf_enabled" {
  description = "Attach an AWS WAF web ACL (scope CLOUDFRONT, us-east-1) to the web distribution. Null uses the stage default (off). Costs money while it exists, see docs/COST_ESTIMATE.md."
  type        = bool
  default     = null
}

variable "admin_email" {
  description = "Email of the one administrator (the Cognito group `admin`). Set it with TF_VAR_admin_email, never in a committed file. Empty creates the group only."
  type        = string
  default     = ""
}

variable "ses_from_email" {
  description = "Optional sender for the welcome email (an Amazon SES verified address in this region). Empty keeps Cognito's own sender. Set it with TF_VAR_ses_from_email."
  type        = string
  default     = ""
}

variable "ses_identity_arn" {
  description = "ARN of the SES identity for ses_from_email. Set it with TF_VAR_ses_identity_arn."
  type        = string
  default     = ""
}
