output "api_url" {
  description = "Dashboard API base URL."
  value       = aws_apigatewayv2_api.this.api_endpoint
}

output "api_id" {
  description = "HTTP API id (CloudWatch dimension ApiId)."
  value       = aws_apigatewayv2_api.this.id
}

output "function_name" {
  description = "API Lambda name."
  value       = aws_lambda_function.this.function_name
}

output "log_group_name" {
  description = "Log group of the API Lambda."
  value       = aws_cloudwatch_log_group.function.name
}

output "role_arn" {
  description = "API Lambda role ARN."
  value       = aws_iam_role.this.arn
}

output "role_name" {
  description = "API Lambda role name."
  value       = aws_iam_role.this.name
}

output "role_policy_json" {
  description = "Inline policy of the API role (not secret). Used by tests to prove it cannot read bookmaker secrets."
  value       = aws_iam_role_policy.this.policy
}
