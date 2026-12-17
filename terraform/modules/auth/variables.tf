variable "stage" {
  description = "Stage name (dev, test or prod)."
  type        = string
}

variable "region" {
  description = "AWS region (used for the hosted domain URL)."
  type        = string
}

variable "web_origin" {
  description = "HTTPS origin of the web app, for example https://d123.cloudfront.net (no trailing slash)."
  type        = string
}

variable "extra_callback_origins" {
  description = "Extra callback origins (for example the local Vite dev server in dev)."
  type        = list(string)
  default     = []
}

variable "domain_prefix" {
  description = "Cognito hosted domain prefix. Must be unique per AWS region. Lowercase letters, digits, hyphens, without aws or cognito."
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$", var.domain_prefix)) && !strcontains(var.domain_prefix, "aws") && !strcontains(var.domain_prefix, "cognito")
    error_message = "domain_prefix must use lowercase letters, digits and hyphens, without \"aws\" or \"cognito\"."
  }
}

variable "mfa_configuration" {
  description = "OPTIONAL (dev, test) or ON (prod, TOTP required)."
  type        = string
  default     = "OPTIONAL"

  validation {
    condition     = contains(["OPTIONAL", "ON"], var.mfa_configuration)
    error_message = "mfa_configuration must be OPTIONAL or ON."
  }
}

variable "threat_protection" {
  description = "Cognito Plus tier with full-function threat protection (paid per active user). Prod only."
  type        = bool
  default     = false
}

variable "deletion_protection" {
  description = "Block deletion of the user pool (prod)."
  type        = bool
  default     = false
}

variable "admin_email" {
  description = "Email of the one administrator. Empty creates the admin group but no user (then add the user by hand and put them in the group)."
  type        = string
  default     = ""

  validation {
    condition     = var.admin_email == "" || can(regex("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$", var.admin_email))
    error_message = "admin_email must be an email address or empty."
  }
}

variable "ses_from_email" {
  description = "Optional sender for the welcome and code emails, for example bet-ai <hello@example.com>. It must be verified in Amazon SES in the same region (and SES must be out of the sandbox to email other people). Empty keeps Cognito's own sender (no-reply@verificationemail.com, 50 emails a day per AWS account)."
  type        = string
  default     = ""
}

variable "ses_identity_arn" {
  description = "ARN of the verified SES identity (address or domain) that ses_from_email belongs to. Required when ses_from_email is set."
  type        = string
  default     = ""

  validation {
    condition     = var.ses_identity_arn == "" || can(regex("^arn:aws[a-z-]*:ses:[a-z0-9-]+:[0-9]{12}:identity/.+$", var.ses_identity_arn))
    error_message = "ses_identity_arn must be an SES identity ARN (arn:aws:ses:<region>:<account>:identity/<address or domain>)."
  }
}
