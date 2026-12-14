output "web_acl_arn" {
  description = "Web ACL ARN, passed to the CloudFront distribution (web_acl_id)."
  value       = aws_wafv2_web_acl.this.arn
}

output "web_acl_name" {
  description = "Web ACL name."
  value       = aws_wafv2_web_acl.this.name
}

output "log_group_name" {
  description = "CloudWatch log group (us-east-1) for blocked and counted requests."
  value       = aws_cloudwatch_log_group.waf.name
}

# Read back from the resources so the env tests can check the deployed shape.
output "scope" {
  description = "Web ACL scope (CLOUDFRONT)."
  value       = aws_wafv2_web_acl.this.scope
}

output "region" {
  description = "Region of the web ACL (us-east-1)."
  value       = aws_wafv2_web_acl.this.region
}

output "managed_rule_groups" {
  description = "AWS managed rule groups in the ACL."
  value = sort([
    for r in aws_wafv2_web_acl.this.rule : one(one(r.statement).managed_rule_group_statement).name
    if length(one(r.statement).managed_rule_group_statement) == 1
  ])
}

output "rate_limits" {
  description = "Per IP rate limit of each rate rule, by rule name."
  value = {
    for r in aws_wafv2_web_acl.this.rule : r.name => one(one(r.statement).rate_based_statement).limit
    if length(one(r.statement).rate_based_statement) == 1
  }
}

output "redacted_headers" {
  description = "Headers redacted from the WAF log."
  value = sort([
    for f in aws_wafv2_web_acl_logging_configuration.this.redacted_fields : lower(one(f.single_header).name)
    if length(f.single_header) == 1
  ])
}
