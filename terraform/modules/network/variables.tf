variable "stage" {
  description = "Stage name (dev, test or prod). Used in resource names."
  type        = string
}

variable "region" {
  description = "AWS region, used to build VPC endpoint service names."
  type        = string
}

variable "cidr" {
  description = "VPC CIDR block."
  type        = string
}

variable "nat_gateway_count" {
  description = "NAT gateways (0, 1 or 2). 0 means Lambdas have NO internet access (fine for Stage 1). Stage 2 ingestion and bookmaker calls need at least 1."
  type        = number
  default     = 0

  validation {
    condition     = contains([0, 1, 2], var.nat_gateway_count)
    error_message = "nat_gateway_count must be 0, 1 or 2."
  }
}

variable "interface_endpoint_services" {
  description = "Interface endpoints to create (service short names). Only what the Lambdas need: sqs (API sends accepted bets) and secretsmanager (execution reads bookmaker secrets)."
  type        = list(string)
  default     = ["sqs", "secretsmanager"]
}

variable "interface_endpoint_az_count" {
  description = "How many AZs get an interface endpoint network interface. 1 halves endpoint cost in dev."
  type        = number
  default     = 1

  validation {
    condition     = contains([1, 2], var.interface_endpoint_az_count)
    error_message = "interface_endpoint_az_count must be 1 or 2."
  }
}

variable "flow_logs_enabled" {
  description = "Send rejected-traffic VPC flow logs to CloudWatch."
  type        = bool
  default     = false
}

variable "log_retention_days" {
  description = "Retention of the flow log group."
  type        = number
  default     = 7
}
