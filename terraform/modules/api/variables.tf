variable "stage" {
  description = "Stage name (dev, test or prod)."
  type        = string
}

variable "region" {
  description = "AWS region."
  type        = string
}

variable "subnet_ids" {
  description = "Subnets for the API Lambda."
  type        = list(string)
}

variable "security_group_id" {
  description = "API Lambda security group (from the network module)."
  type        = string
}

variable "zip_path" {
  description = "Path to the backend zip (backend/dist/api.zip). A placeholder that answers 503 is used when the file does not exist yet."
  type        = string
}

variable "handler" {
  description = "Python handler inside the zip."
  type        = string
  default     = "betai.api.lambda_handler.handler"
}

variable "memory_mb" {
  description = "API Lambda memory."
  type        = number
  default     = 512
}

variable "throttle_rate_limit" {
  description = "Steady-state requests per second for the whole API."
  type        = number
}

variable "throttle_burst_limit" {
  description = "Burst requests for the whole API."
  type        = number
}

variable "user_pool_id" {
  description = "Cognito user pool id (COGNITO_USER_POOL_ID)."
  type        = string
}

variable "client_id" {
  description = "Cognito SPA client id (COGNITO_CLIENT_ID and the JWT audience)."
  type        = string
}

variable "issuer_url" {
  description = "Cognito issuer URL for the JWT authorizer."
  type        = string
}

variable "hosted_domain_url" {
  description = "Cognito hosted domain URL, written to the SPA runtime config."
  type        = string
}

variable "web_origin" {
  description = "HTTPS origin of the web app (WEB_ORIGIN and the CORS origin)."
  type        = string
}

variable "extra_cors_origins" {
  description = "Extra CORS origins (the local Vite dev server in dev)."
  type        = list(string)
  default     = []
}

variable "web_bucket_name" {
  description = "Site bucket that receives config.json (runtime config for the SPA)."
  type        = string
}

variable "db_host" {
  description = "Aurora writer endpoint (DB_HOST)."
  type        = string
}

variable "db_name" {
  description = "Database name (DB_NAME)."
  type        = string
}

variable "db_user" {
  description = "PostgreSQL user (IAM authentication) for the API (DB_USER)."
  type        = string
  default     = "betai_app"
}

variable "db_cluster_resource_id" {
  description = "Aurora cluster resource id for the rds-db:connect ARN."
  type        = string
}

variable "execution_queue_arn" {
  description = "Execution queue ARN. The API role may only send to it."
  type        = string
}

variable "execution_queue_url" {
  description = "Execution queue URL (EXECUTION_QUEUE_URL)."
  type        = string
}

variable "queue_kms_key_arn" {
  description = "KMS key that encrypts the execution queue."
  type        = string
}

variable "bookmaker_secret_prefix" {
  description = "Secret name prefix the API role is explicitly denied (bet-ai/<stage>/bookmaker/)."
  type        = string
}

variable "bookmaker_kms_key_arn" {
  description = "Bookmaker KMS key. The API role is explicitly denied use of it."
  type        = string
}

variable "log_retention_days" {
  description = "CloudWatch log retention for the Lambda and the API access logs."
  type        = number
  default     = 7
}

variable "log_level" {
  description = "LOG_LEVEL environment variable."
  type        = string
  default     = "INFO"
}

variable "user_pool_arn" {
  description = "ARN of the Cognito user pool the identity function may manage."
  type        = string
}

variable "ai_queue_arn" {
  description = "AI analyst queue ARN (module ai). The API may only send to it."
  type        = string
}

variable "ai_queue_url" {
  description = "AI analyst queue URL (AI_QUEUE_URL)."
  type        = string
}

variable "ai_results_bucket_name" {
  description = "AI results bucket (AI_RESULTS_BUCKET). The API reads and deletes results/*."
  type        = string
}

variable "ai_results_bucket_arn" {
  description = "AI results bucket ARN."
  type        = string
}

variable "ai_secret_arns" {
  description = "The two AI key secrets. Only the AI keys function may write (never read) them."
  type        = list(string)
}

variable "ai_secret_prefix" {
  description = "AI key secret name prefix, bet-ai/<stage>/ai/."
  type        = string
}
