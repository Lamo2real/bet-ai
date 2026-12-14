variable "stage" {
  description = "Stage name (dev, test or prod)."
  type        = string
}

variable "rate_limit_per_ip" {
  description = "Most requests one client IP may send to the CloudFront distribution in one evaluation window before WAF blocks it. 100 is this module's own floor (stricter than AWS, which accepts lower limits), chosen so a typo cannot lock out normal use."
  type        = number
  default     = 1000

  validation {
    condition     = var.rate_limit_per_ip >= 100 && var.rate_limit_per_ip <= 2000000000 && floor(var.rate_limit_per_ip) == var.rate_limit_per_ip
    error_message = "rate_limit_per_ip must be a whole number from 100 to 2000000000."
  }
}

variable "api_rate_limit_per_ip" {
  description = "Stricter per IP limit for request paths under api_path_prefix. Only counts requests that reach CloudFront: the HTTP API is called on its own execute-api address today (see README). Same floor of 100 as rate_limit_per_ip, set by this module, not by AWS."
  type        = number
  default     = 300

  validation {
    condition     = var.api_rate_limit_per_ip >= 100 && var.api_rate_limit_per_ip <= 2000000000 && floor(var.api_rate_limit_per_ip) == var.api_rate_limit_per_ip
    error_message = "api_rate_limit_per_ip must be a whole number from 100 to 2000000000."
  }
}

variable "api_path_prefix" {
  description = "Path prefix the stricter API rate rule applies to."
  type        = string
  default     = "/v1/"
}

variable "rate_window_seconds" {
  description = "Evaluation window of both rate rules, in seconds (AWS allows 60, 120, 300 or 600)."
  type        = number
  default     = 300

  validation {
    condition     = contains([60, 120, 300, 600], var.rate_window_seconds)
    error_message = "rate_window_seconds must be 60, 120, 300 or 600."
  }
}

variable "max_body_bytes" {
  description = "Requests with a body larger than this are blocked. Bodies larger than the 16 KB CloudFront inspection limit are treated as too large (oversize handling MATCH)."
  type        = number
  default     = 16384

  validation {
    condition     = var.max_body_bytes >= 1 && var.max_body_bytes <= 16384
    error_message = "max_body_bytes must be from 1 to 16384 (the default CloudFront body inspection limit)."
  }
}

variable "log_retention_days" {
  description = "Retention of the WAF log group. Kept short: the logs hold client IPs and request paths."
  type        = number
  default     = 7
}

variable "log_all_requests" {
  description = "false keeps only BLOCK and COUNT decisions in the log (cheaper, less personal data). true logs every request."
  type        = bool
  default     = false
}
