mock_provider "aws" {
  mock_resource "aws_wafv2_web_acl" {
    defaults = { arn = "arn:aws:wafv2:us-east-1:123456789012:global/webacl/bet-ai-dev-web/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" }
  }
  mock_resource "aws_cloudwatch_log_group" {
    defaults = { arn = "arn:aws:logs:us-east-1:123456789012:log-group:aws-waf-logs-bet-ai-dev-web" }
  }
}

variables {
  stage = "dev"
}

run "acl_is_cloudfront_scope_in_us_east_1_and_allows_by_default" {
  assert {
    condition     = aws_wafv2_web_acl.this.scope == "CLOUDFRONT" && aws_wafv2_web_acl.this.region == "us-east-1"
    error_message = "A web ACL for CloudFront must have scope CLOUDFRONT and live in us-east-1."
  }
  assert {
    condition     = length(one(aws_wafv2_web_acl.this.default_action).allow) == 1 && length(one(aws_wafv2_web_acl.this.default_action).block) == 0
    error_message = "The default action allows; the rules block."
  }
  assert {
    condition     = one(aws_wafv2_web_acl.this.visibility_config).cloudwatch_metrics_enabled && one(aws_wafv2_web_acl.this.visibility_config).sampled_requests_enabled
    error_message = "The ACL publishes CloudWatch metrics and keeps sampled requests."
  }
  assert {
    condition     = alltrue([for r in aws_wafv2_web_acl.this.rule : one(r.visibility_config).cloudwatch_metrics_enabled && one(r.visibility_config).sampled_requests_enabled])
    error_message = "Every rule publishes CloudWatch metrics and keeps sampled requests."
  }
  assert {
    condition     = length(distinct([for r in aws_wafv2_web_acl.this.rule : r.priority])) == length(aws_wafv2_web_acl.this.rule)
    error_message = "Rule priorities are unique."
  }
}

run "aws_managed_rule_groups_are_enforced" {
  assert {
    condition = toset([
      for r in aws_wafv2_web_acl.this.rule : one(one(r.statement).managed_rule_group_statement).name
      if length(one(r.statement).managed_rule_group_statement) == 1
      ]) == toset([
      "AWSManagedRulesCommonRuleSet",
      "AWSManagedRulesKnownBadInputsRuleSet",
      "AWSManagedRulesAmazonIpReputationList",
    ])
    error_message = "Common, KnownBadInputs and AmazonIpReputationList are in the ACL."
  }
  assert {
    condition = alltrue([
      for r in aws_wafv2_web_acl.this.rule :
      one(one(r.statement).managed_rule_group_statement).vendor_name == "AWS" && length(one(r.override_action).none) == 1 && length(one(r.override_action).count) == 0
      if length(one(r.statement).managed_rule_group_statement) == 1
    ])
    error_message = "Managed rule groups are vendor AWS and not overridden to count only."
  }
}

run "rate_limits_block_per_ip" {
  variables {
    rate_limit_per_ip     = 2000
    api_rate_limit_per_ip = 200
    rate_window_seconds   = 60
  }
  assert {
    condition = one([
      for r in aws_wafv2_web_acl.this.rule : one(one(r.statement).rate_based_statement)
      if r.name == "rate-limit-per-ip"
    ]).limit == 2000
    error_message = "The site-wide per IP rate limit is configurable."
  }
  assert {
    condition = alltrue([
      for r in aws_wafv2_web_acl.this.rule :
      one(one(r.statement).rate_based_statement).aggregate_key_type == "IP" && one(one(r.statement).rate_based_statement).evaluation_window_sec == 60 && length(one(r.action).block) == 1
      if length(one(r.statement).rate_based_statement) == 1
    ])
    error_message = "Rate rules count per IP over the configured window and block."
  }
  assert {
    condition = one([
      for r in aws_wafv2_web_acl.this.rule : one(one(r.statement).rate_based_statement)
      if r.name == "rate-limit-api-per-ip"
    ]).limit == 200
    error_message = "The API path rate limit is configurable."
  }
  assert {
    condition = one([
      for r in aws_wafv2_web_acl.this.rule : one(one(one(one(r.statement).rate_based_statement).scope_down_statement).byte_match_statement)
      if r.name == "rate-limit-api-per-ip"
    ]).search_string == "/v1/"
    error_message = "The API rate rule is scoped to paths starting with /v1/."
  }
}

run "rate_limit_below_the_module_floor_is_rejected" {
  command = plan
  variables {
    rate_limit_per_ip = 50
  }
  expect_failures = [var.rate_limit_per_ip]
}

run "large_bodies_are_blocked" {
  assert {
    condition = one([
      for r in aws_wafv2_web_acl.this.rule : one(one(r.statement).size_constraint_statement)
      if r.name == "max-body-size"
    ]).size == 16384
    error_message = "Bodies over 16 KB are blocked."
  }
  assert {
    condition = one([
      for r in aws_wafv2_web_acl.this.rule : one(one(one(one(r.statement).size_constraint_statement).field_to_match).body).oversize_handling
      if r.name == "max-body-size"
    ]) == "MATCH"
    error_message = "A body larger than the inspection limit counts as too large."
  }
}

run "logging_redacts_authorization_and_cookie_and_keeps_only_decisions" {
  assert {
    condition     = startswith(aws_cloudwatch_log_group.waf.name, "aws-waf-logs-") && aws_cloudwatch_log_group.waf.region == "us-east-1"
    error_message = "WAF logs go to a log group named aws-waf-logs-* in us-east-1."
  }
  assert {
    condition     = aws_cloudwatch_log_group.waf.retention_in_days == 7
    error_message = "WAF logs are kept for a short time."
  }
  assert {
    condition     = toset(aws_wafv2_web_acl_logging_configuration.this.log_destination_configs) == toset([aws_cloudwatch_log_group.waf.arn]) && aws_wafv2_web_acl_logging_configuration.this.resource_arn == aws_wafv2_web_acl.this.arn
    error_message = "The ACL logs to its own log group."
  }
  assert {
    condition = toset([
      for f in aws_wafv2_web_acl_logging_configuration.this.redacted_fields : lower(one(f.single_header).name)
      if length(f.single_header) == 1
    ]) == toset(["authorization", "cookie"])
    error_message = "The Authorization and Cookie headers are redacted from WAF logs."
  }
  assert {
    condition     = one(aws_wafv2_web_acl_logging_configuration.this.logging_filter).default_behavior == "DROP"
    error_message = "By default only BLOCK and COUNT decisions are logged."
  }
}

run "logging_everything_still_redacts" {
  variables {
    log_all_requests = true
  }
  assert {
    condition     = length(aws_wafv2_web_acl_logging_configuration.this.logging_filter) == 0
    error_message = "log_all_requests removes the filter."
  }
  assert {
    condition     = length(aws_wafv2_web_acl_logging_configuration.this.redacted_fields) == 2
    error_message = "Redaction does not depend on the filter."
  }
}
