mock_provider "aws" {
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012" }
  }
  mock_data "aws_availability_zones" {
    defaults = { names = ["eu-north-1a", "eu-north-1b", "eu-north-1c"] }
  }
  mock_data "aws_cloudfront_cache_policy" {
    defaults = { id = "658327ea-f89d-4fab-a63d-7e88639e58f6" }
  }

  mock_resource "aws_kms_key" {
    defaults = {
      arn    = "arn:aws:kms:eu-north-1:123456789012:key/11111111-2222-3333-4444-555555555555"
      key_id = "11111111-2222-3333-4444-555555555555"
    }
  }
  mock_resource "aws_iam_role" {
    defaults = { arn = "arn:aws:iam::123456789012:role/mock-role" }
  }
  mock_resource "aws_sqs_queue" {
    defaults = {
      arn = "arn:aws:sqs:eu-north-1:123456789012:mock-queue"
      url = "https://sqs.eu-north-1.amazonaws.com/123456789012/mock-queue"
    }
  }
  mock_resource "aws_s3_bucket" {
    defaults = { arn = "arn:aws:s3:::mock-bucket" }
  }
  mock_resource "aws_cloudwatch_log_group" {
    defaults = { arn = "arn:aws:logs:eu-north-1:123456789012:log-group:/mock" }
  }
  mock_resource "aws_lambda_function" {
    defaults = {
      arn        = "arn:aws:lambda:eu-north-1:123456789012:function:mock"
      invoke_arn = "arn:aws:apigateway:eu-north-1:lambda:path/2015-03-31/functions/arn:aws:lambda:eu-north-1:123456789012:function:mock/invocations"
    }
  }
  mock_resource "aws_sns_topic" {
    defaults = { arn = "arn:aws:sns:eu-north-1:123456789012:mock-topic" }
  }
  mock_resource "aws_wafv2_web_acl" {
    defaults = { arn = "arn:aws:wafv2:us-east-1:123456789012:global/webacl/bet-ai-prod-web/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" }
  }
  mock_resource "aws_cloudfront_distribution" {
    defaults = { arn = "arn:aws:cloudfront::123456789012:distribution/EMOCK" }
  }
  mock_resource "aws_cognito_user_pool" {
    defaults = {
      arn = "arn:aws:cognito-idp:eu-north-1:123456789012:userpool/eu-north-1_mock"
      id  = "eu-north-1_mockpool"
    }
  }
  mock_resource "aws_apigatewayv2_api" {
    defaults = { execution_arn = "arn:aws:execute-api:eu-north-1:123456789012:mockapi" }
  }
  mock_resource "aws_rds_cluster" {
    defaults = {
      arn                 = "arn:aws:rds:eu-north-1:123456789012:cluster:mock"
      cluster_resource_id = "cluster-ABCDEFGHIJKLMNOP"
      master_user_secret  = [{ secret_arn = "arn:aws:secretsmanager:eu-north-1:123456789012:secret:rds!cluster-mock", kms_key_id = "mock", secret_status = "active" }]
    }
  }
}

mock_provider "archive" {}

# Whole-environment checks: the root module is applied against a mocked AWS provider (no credentials).
# Stage-specific expectations for prod: protected, always on.

run "prod_is_protected" {
  assert {
    condition     = module.database.deletion_protection == true
    error_message = "Prod database must have deletion protection."
  }
  assert {
    condition     = module.database.min_capacity == 0.5
    error_message = "Prod Aurora keeps a small always-on floor."
  }
  assert {
    condition     = module.auth.mfa_configuration == "ON"
    error_message = "Prod must require MFA (TOTP)."
  }
  assert {
    condition     = module.auth.deletion_protection == "ACTIVE"
    error_message = "Prod user pool must have deletion protection."
  }
  assert {
    condition     = length(module.network.nat_gateway_ids) == 1
    error_message = "Prod has one NAT gateway."
  }
}

run "bookmaker_secrets_are_readable_only_by_the_execution_role" {
  assert {
    condition = length([
      for s in jsondecode(module.execution.role_policy_json).Statement :
      s if s.Effect == "Allow" && contains(s.Action, "secretsmanager:GetSecretValue")
    ]) == 1
    error_message = "The execution role has exactly one secret read statement."
  }
  assert {
    condition = alltrue([
      for s in jsondecode(module.api.role_policy_json).Statement :
      s.Effect == "Deny" || !anytrue([for a in s.Action : startswith(a, "secretsmanager:")])
    ])
    error_message = "The API role must never be allowed Secrets Manager access."
  }
  assert {
    condition     = module.execution.bookmaker_secret_prefix == "bet-ai/prod/bookmaker/"
    error_message = "Prefix convention bet-ai/<stage>/bookmaker/."
  }
}

run "ingestion_is_disabled_a_budget_exists_and_outputs_hold_no_secrets" {
  assert {
    condition     = alltrue([for state in values(module.ingestion.schedule_states) : state == "DISABLED"])
    error_message = "Ingestion schedules are created DISABLED."
  }
  assert {
    condition     = module.execution.reconcile_schedule_state == "DISABLED"
    error_message = "The reconciliation schedule is created DISABLED."
  }
  assert {
    condition     = module.execution.reconcile_function_name == "bet-ai-prod-reconcile"
    error_message = "The reconciliation Lambda exists (and is alarmed on through monitoring)."
  }
  assert {
    condition     = module.monitoring.stuck_bet_alarm_name == "bet-ai-prod-stuck-bet"
    error_message = "A bet stuck in SUBMISSION_UNKNOWN raises an alarm (reconcile log lines feed the metric)."
  }
  assert {
    condition     = module.monitoring.budget_name == "bet-ai-prod-monthly"
    error_message = "The monthly budget must exist."
  }
  assert {
    condition     = !strcontains(lower(jsonencode(output.db_admin_secret_arn)), "password")
    error_message = "Outputs hold ARNs only, never secret values."
  }
}

run "waf_is_off_by_default" {
  assert {
    condition     = length(module.waf) == 0 && module.web.web_acl_arn == null && output.waf_web_acl_arn == null
    error_message = "WAF is off by default in prod (planned before LIVE mode)."
  }
}

run "waf_switch_protects_cloudfront" {
  variables {
    waf_enabled = true
  }
  assert {
    condition     = module.web.web_acl_arn == module.waf[0].web_acl_arn && output.waf_web_acl_arn == module.waf[0].web_acl_arn
    error_message = "With waf_enabled the web ACL is attached to the CloudFront distribution."
  }
  assert {
    condition     = module.waf[0].scope == "CLOUDFRONT" && module.waf[0].region == "us-east-1"
    error_message = "The web ACL has scope CLOUDFRONT and is created in us-east-1."
  }
  assert {
    condition     = module.waf[0].managed_rule_groups == tolist(["AWSManagedRulesAmazonIpReputationList", "AWSManagedRulesCommonRuleSet", "AWSManagedRulesKnownBadInputsRuleSet"])
    error_message = "The three AWS managed rule groups are in the ACL."
  }
  assert {
    condition     = module.waf[0].rate_limits == { "rate-limit-api-per-ip" = 300, "rate-limit-per-ip" = 1000 }
    error_message = "The per IP rate limits come from the stage settings."
  }
  assert {
    condition     = module.waf[0].redacted_headers == tolist(["authorization", "cookie"])
    error_message = "Authorization and Cookie are redacted from the WAF log."
  }
  assert {
    condition     = output.waf_log_group_name == "aws-waf-logs-bet-ai-prod-web"
    error_message = "WAF logs go to the stage's aws-waf-logs-* log group."
  }
}
