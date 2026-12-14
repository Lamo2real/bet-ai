# No secret values here. Only names, ids, ARNs and URLs.
output "web_url" {
  description = "Open this address to use the app."
  value       = module.web.web_origin
}

output "site_bucket_name" {
  description = "Upload the built SPA here (aws s3 sync)."
  value       = module.web.bucket_name
}

output "distribution_id" {
  description = "CloudFront distribution id (for cache invalidation after a web deploy)."
  value       = module.web.distribution_id
}

output "api_url" {
  description = "Dashboard API base URL."
  value       = module.api.api_url
}

output "user_pool_id" {
  description = "Cognito user pool id."
  value       = module.auth.user_pool_id
}

output "user_pool_client_id" {
  description = "Cognito SPA client id."
  value       = module.auth.client_id
}

output "cognito_hosted_domain" {
  description = "Cognito hosted sign-in domain."
  value       = module.auth.hosted_domain_url
}

output "db_endpoint" {
  description = "Aurora writer endpoint."
  value       = module.database.endpoint
}

output "db_cluster_resource_id" {
  description = "Aurora cluster resource id (rds-db:connect ARNs)."
  value       = module.database.cluster_resource_id
}

output "db_admin_secret_arn" {
  description = "ARN (not the value) of the admin secret, for running migrations."
  value       = module.database.master_user_secret_arn
}

output "data_bucket_name" {
  description = "S3 data bucket."
  value       = module.database.data_bucket_name
}

output "execution_queue_url" {
  description = "Execution queue URL."
  value       = module.execution.queue_url
}

output "bookmaker_secret_prefix" {
  description = "Only the execution role may read secrets under this prefix."
  value       = module.execution.bookmaker_secret_prefix
}

output "alarm_topic_arn" {
  description = "SNS topic for alarms and budget notifications."
  value       = module.monitoring.alarm_topic_arn
}

output "api_function_name" {
  description = "API Lambda name."
  value       = module.api.function_name
}

output "execution_function_name" {
  description = "Execution Lambda name."
  value       = module.execution.function_name
}

output "waf_web_acl_arn" {
  description = "AWS WAF web ACL on CloudFront, or null when WAF is off."
  value       = local.waf_enabled ? module.waf[0].web_acl_arn : null
}

output "waf_log_group_name" {
  description = "WAF log group in us-east-1, or null when WAF is off."
  value       = local.waf_enabled ? module.waf[0].log_group_name : null
}
