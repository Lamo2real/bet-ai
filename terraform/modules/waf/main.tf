# AWS WAF for the CloudFront distribution of the web app.
#
# A web ACL that protects CloudFront must have scope CLOUDFRONT and be created in us-east-1, and so must
# its CloudWatch log group. The pinned AWS provider (6.x) has a per-resource region argument, so this module
# sets region = "us-east-1" on its resources and needs no aliased provider.
#
# The HTTP API cannot be associated with a web ACL (AWS WAF supports REST APIs, not HTTP APIs). The SPA calls
# the API on its execute-api address, so this ACL does not see API traffic. See README.md.

locals {
  region      = "us-east-1"
  name        = "bet-ai-${var.stage}-web"
  metric_base = "bet-ai-${var.stage}-web"

  # AWS managed rule groups, evaluated first. They block on their own rule actions (override none).
  managed_rule_groups = {
    common = {
      priority = 10
      name     = "AWSManagedRulesCommonRuleSet"
    }
    known_bad_inputs = {
      priority = 20
      name     = "AWSManagedRulesKnownBadInputsRuleSet"
    }
    ip_reputation = {
      priority = 30
      name     = "AWSManagedRulesAmazonIpReputationList"
    }
  }
}

resource "aws_wafv2_web_acl" "this" {
  region      = local.region
  name        = local.name
  description = "bet-ai ${var.stage}: managed rules, per IP rate limits and a body size limit for the web app"
  scope       = "CLOUDFRONT"

  default_action {
    allow {}
  }

  dynamic "rule" {
    for_each = local.managed_rule_groups
    content {
      name     = "aws-${replace(rule.key, "_", "-")}"
      priority = rule.value.priority

      override_action {
        none {}
      }

      statement {
        managed_rule_group_statement {
          vendor_name = "AWS"
          name        = rule.value.name
        }
      }

      visibility_config {
        cloudwatch_metrics_enabled = true
        metric_name                = "${local.metric_base}-aws-${replace(rule.key, "_", "-")}"
        sampled_requests_enabled   = true
      }
    }
  }

  # Stricter limit for API paths. Effective only for requests that pass through CloudFront.
  rule {
    name     = "rate-limit-api-per-ip"
    priority = 40

    action {
      block {}
    }

    statement {
      rate_based_statement {
        limit                 = var.api_rate_limit_per_ip
        aggregate_key_type    = "IP"
        evaluation_window_sec = var.rate_window_seconds

        scope_down_statement {
          byte_match_statement {
            positional_constraint = "STARTS_WITH"
            search_string         = var.api_path_prefix

            field_to_match {
              uri_path {}
            }

            text_transformation {
              priority = 0
              type     = "NONE"
            }
          }
        }
      }
    }

    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "${local.metric_base}-rate-limit-api-per-ip"
      sampled_requests_enabled   = true
    }
  }

  # Limit for every request to the distribution.
  rule {
    name     = "rate-limit-per-ip"
    priority = 50

    action {
      block {}
    }

    statement {
      rate_based_statement {
        limit                 = var.rate_limit_per_ip
        aggregate_key_type    = "IP"
        evaluation_window_sec = var.rate_window_seconds
      }
    }

    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "${local.metric_base}-rate-limit-per-ip"
      sampled_requests_enabled   = true
    }
  }

  # The site only serves GET and HEAD, so a large body is never legitimate.
  rule {
    name     = "max-body-size"
    priority = 60

    action {
      block {}
    }

    statement {
      size_constraint_statement {
        comparison_operator = "GT"
        size                = var.max_body_bytes

        field_to_match {
          body {
            oversize_handling = "MATCH"
          }
        }

        text_transformation {
          priority = 0
          type     = "NONE"
        }
      }
    }

    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "${local.metric_base}-max-body-size"
      sampled_requests_enabled   = true
    }
  }

  visibility_config {
    cloudwatch_metrics_enabled = true
    metric_name                = local.metric_base
    sampled_requests_enabled   = true
  }
}

# WAF only delivers to log groups whose name starts with aws-waf-logs-. WAF adds the log group
# resource policy it needs when the logging configuration is created.
resource "aws_cloudwatch_log_group" "waf" {
  region            = local.region
  name              = "aws-waf-logs-bet-ai-${var.stage}-web"
  retention_in_days = var.log_retention_days
}

resource "aws_wafv2_web_acl_logging_configuration" "this" {
  region                  = local.region
  resource_arn            = aws_wafv2_web_acl.this.arn
  log_destination_configs = [aws_cloudwatch_log_group.waf.arn]

  # Never write tokens or session cookies to the log.
  redacted_fields {
    single_header {
      name = "authorization"
    }
  }

  redacted_fields {
    single_header {
      name = "cookie"
    }
  }

  dynamic "logging_filter" {
    for_each = var.log_all_requests ? [] : [1]
    content {
      default_behavior = "DROP"

      filter {
        behavior    = "KEEP"
        requirement = "MEETS_ANY"

        condition {
          action_condition {
            action = "BLOCK"
          }
        }

        condition {
          action_condition {
            action = "COUNT"
          }
        }
      }
    }
  }
}
