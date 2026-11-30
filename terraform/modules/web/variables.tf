variable "stage" {
  description = "Stage name (dev, test or prod)."
  type        = string
}

variable "region" {
  description = "AWS region (for the CSP connect-src entries)."
  type        = string
}

variable "cognito_domain_prefix" {
  description = "Cognito hosted domain prefix, so the CSP can allow exactly that origin."
  type        = string
}

variable "api_connect_origin" {
  description = "Exact API origin for the CSP (for example https://abc123.execute-api.eu-north-1.amazonaws.com). Empty means the regional execute-api wildcard, which avoids a dependency cycle between CloudFront and the API on the first apply."
  type        = string
  default     = ""
}

variable "custom_domain_name" {
  description = "Optional custom domain. Needs an ACM certificate in us-east-1 (a CloudFront rule)."
  type        = string
  default     = ""
}

variable "custom_certificate_arn" {
  description = "ACM certificate ARN (us-east-1) for custom_domain_name. With a custom certificate CloudFront enforces TLS 1.2 or newer."
  type        = string
  default     = ""

  validation {
    condition     = (var.custom_domain_name == "") == (var.custom_certificate_arn == "")
    error_message = "Set both custom_domain_name and custom_certificate_arn, or neither."
  }
}

variable "protect_data" {
  description = "Prod: do not force-destroy the site bucket."
  type        = bool
  default     = false
}
