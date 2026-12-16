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

variables {
  stage         = "dev"
  region        = "eu-north-1"
  web_origin    = "https://d111111abcdef8.cloudfront.net"
  domain_prefix = "bet-ai-dev"
}

run "self_sign_up_is_disabled_and_passwords_are_strong" {
  assert {
    condition     = aws_cognito_user_pool.this.admin_create_user_config[0].allow_admin_create_user_only == true
    error_message = "Self sign-up must be disabled."
  }
  assert {
    condition = (
      aws_cognito_user_pool.this.password_policy[0].minimum_length >= 14 &&
      aws_cognito_user_pool.this.password_policy[0].require_lowercase &&
      aws_cognito_user_pool.this.password_policy[0].require_uppercase &&
      aws_cognito_user_pool.this.password_policy[0].require_numbers &&
      aws_cognito_user_pool.this.password_policy[0].require_symbols
    )
    error_message = "Passwords must be at least 14 characters with all four character classes."
  }
  assert {
    condition     = aws_cognito_user_pool.this.software_token_mfa_configuration[0].enabled == true
    error_message = "TOTP must be available as a second factor."
  }
}

run "dev_mfa_is_optional" {
  assert {
    condition     = aws_cognito_user_pool.this.mfa_configuration == "OPTIONAL" && aws_cognito_user_pool.this.deletion_protection == "INACTIVE"
    error_message = "Dev MFA is optional and the pool is disposable."
  }
}

run "prod_requires_totp_mfa_and_deletion_protection" {
  variables {
    stage               = "prod"
    domain_prefix       = "bet-ai-prod"
    mfa_configuration   = "ON"
    threat_protection   = true
    deletion_protection = true
  }
  assert {
    condition     = aws_cognito_user_pool.this.mfa_configuration == "ON"
    error_message = "Prod must require MFA."
  }
  assert {
    condition     = aws_cognito_user_pool.this.software_token_mfa_configuration[0].enabled == true
    error_message = "Prod MFA must be TOTP."
  }
  assert {
    condition     = aws_cognito_user_pool.this.deletion_protection == "ACTIVE" && aws_cognito_user_pool.this.user_pool_tier == "PLUS"
    error_message = "Prod has deletion protection and the Plus tier."
  }
  assert {
    condition     = aws_cognito_user_pool.this.user_pool_add_ons[0].advanced_security_mode == "ENFORCED"
    error_message = "Prod enables threat protection."
  }
  assert {
    condition     = aws_cognito_user_pool_client.web.refresh_token_validity == 7
    error_message = "Prod refresh tokens last 7 days."
  }
}

run "spa_client_is_public_with_code_flow_only" {
  assert {
    condition     = aws_cognito_user_pool_client.web.generate_secret == false
    error_message = "The SPA client must not have a secret."
  }
  assert {
    condition     = aws_cognito_user_pool_client.web.allowed_oauth_flows == toset(["code"])
    error_message = "Only the authorization code flow is allowed (no implicit flow)."
  }
  assert {
    condition     = aws_cognito_user_pool_client.web.callback_urls == toset(["https://d111111abcdef8.cloudfront.net/auth/callback"])
    error_message = "Callback must be the web origin only."
  }
  assert {
    condition     = aws_cognito_user_pool_client.web.prevent_user_existence_errors == "ENABLED" && aws_cognito_user_pool_client.web.enable_token_revocation == true
    error_message = "User existence errors hidden, token revocation on."
  }
  # bet-ai's own sign-in screens use SRP and refresh tokens. The plain password flow stays off, so a
  # password is never sent to Cognito in clear.
  assert {
    condition     = toset(aws_cognito_user_pool_client.web.explicit_auth_flows) == toset(["ALLOW_USER_SRP_AUTH", "ALLOW_REFRESH_TOKEN_AUTH"])
    error_message = "The web client allows exactly SRP sign-in and refresh tokens."
  }
  assert {
    condition     = !contains(tolist(aws_cognito_user_pool_client.web.explicit_auth_flows), "ALLOW_USER_PASSWORD_AUTH")
    error_message = "ALLOW_USER_PASSWORD_AUTH must stay off."
  }
}

run "extra_origins_are_added_for_local_development" {
  variables {
    extra_callback_origins = ["http://localhost:5173"]
  }
  assert {
    condition     = contains(aws_cognito_user_pool_client.web.callback_urls, "http://localhost:5173/auth/callback")
    error_message = "The local dev origin must be allowed when asked for."
  }
}

run "bad_domain_prefix_is_rejected" {
  command = plan
  variables {
    domain_prefix = "my-cognito-app"
  }
  expect_failures = [var.domain_prefix]
}

run "the_admin_group_exists_but_no_admin_user_without_an_email" {
  assert {
    condition     = aws_cognito_user_group.admin.name == "admin"
    error_message = "The group `admin` is what makes someone the administrator."
  }
  assert {
    condition     = length(aws_cognito_user.admin) == 0 && length(aws_cognito_user_in_group.admin) == 0
    error_message = "Without an admin email no admin user is created."
  }
}

run "one_admin_user_in_the_admin_group_when_an_email_is_given" {
  variables {
    admin_email = "owner@example.test"
  }
  assert {
    condition     = length(aws_cognito_user.admin) == 1 && length(aws_cognito_user_in_group.admin) == 1 && aws_cognito_user_in_group.admin[0].group_name == "admin"
    error_message = "Exactly one admin user, in the admin group."
  }
}

run "a_bad_admin_email_is_refused" {
  command = plan
  variables {
    admin_email = "not an email"
  }
  expect_failures = [var.admin_email]
}
