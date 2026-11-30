output "user_pool_id" {
  description = "Cognito user pool id."
  value       = aws_cognito_user_pool.this.id
}

output "user_pool_arn" {
  description = "Cognito user pool ARN."
  value       = aws_cognito_user_pool.this.arn
}

output "client_id" {
  description = "SPA app client id (public, no secret)."
  value       = aws_cognito_user_pool_client.web.id
}

output "issuer_url" {
  description = "JWT issuer used by the API Gateway authorizer."
  value       = "https://cognito-idp.${var.region}.amazonaws.com/${aws_cognito_user_pool.this.id}"
}

output "hosted_domain_url" {
  description = "https://<prefix>.auth.<region>.amazoncognito.com"
  value       = "https://${aws_cognito_user_pool_domain.this.domain}.auth.${var.region}.amazoncognito.com"
}

output "mfa_configuration" {
  description = "MFA mode of the user pool (OPTIONAL or ON)."
  value       = aws_cognito_user_pool.this.mfa_configuration
}

output "deletion_protection" {
  description = "ACTIVE or INACTIVE."
  value       = aws_cognito_user_pool.this.deletion_protection
}
