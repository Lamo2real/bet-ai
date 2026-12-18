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
  stage                 = "dev"
  region                = "eu-north-1"
  cognito_domain_prefix = "bet-ai-dev"
}

run "site_bucket_is_private_and_tls_only" {
  assert {
    condition = alltrue([
      aws_s3_bucket_public_access_block.site.block_public_acls,
      aws_s3_bucket_public_access_block.site.block_public_policy,
      aws_s3_bucket_public_access_block.site.ignore_public_acls,
      aws_s3_bucket_public_access_block.site.restrict_public_buckets,
    ])
    error_message = "The site bucket must block all public access."
  }
  assert {
    condition     = strcontains(aws_s3_bucket_policy.site.policy, "aws:SecureTransport")
    error_message = "The site bucket must deny non-TLS requests."
  }
  assert {
    condition     = strcontains(aws_s3_bucket_policy.site.policy, "cloudfront.amazonaws.com") && strcontains(aws_s3_bucket_policy.site.policy, "AWS:SourceArn")
    error_message = "Only the CloudFront distribution may read the bucket."
  }
  assert {
    condition     = one(one(aws_s3_bucket_server_side_encryption_configuration.site.rule).apply_server_side_encryption_by_default).sse_algorithm == "AES256"
    error_message = "The site bucket must be encrypted."
  }
}

run "cloudfront_uses_oac_spa_fallback_and_https_only" {
  assert {
    condition     = aws_cloudfront_origin_access_control.site.signing_behavior == "always" && aws_cloudfront_origin_access_control.site.origin_access_control_origin_type == "s3"
    error_message = "Origin Access Control must sign every request."
  }
  assert {
    condition     = one(aws_cloudfront_distribution.this.default_cache_behavior).viewer_protocol_policy == "redirect-to-https" && length(setsubtract(one(aws_cloudfront_distribution.this.default_cache_behavior).allowed_methods, ["GET", "HEAD"])) == 0
    error_message = "HTTPS only, read-only methods."
  }
  assert {
    condition     = toset([for e in aws_cloudfront_distribution.this.custom_error_response : e.error_code]) == toset([403, 404]) && alltrue([for e in aws_cloudfront_distribution.this.custom_error_response : e.response_page_path == "/index.html" && e.response_code == 200])
    error_message = "403 and 404 fall back to /index.html with status 200."
  }
}

run "csp_allows_only_self_api_cognito_and_github_api" {
  assert {
    condition     = one(one(aws_cloudfront_response_headers_policy.security.security_headers_config).content_security_policy).content_security_policy == "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self' https://*.execute-api.eu-north-1.amazonaws.com https://bet-ai-dev.auth.eu-north-1.amazoncognito.com https://cognito-idp.eu-north-1.amazonaws.com https://api.github.com; form-action 'self' https://bet-ai-dev.auth.eu-north-1.amazoncognito.com; frame-ancestors 'none'; base-uri 'self'; object-src 'none'; upgrade-insecure-requests"
    error_message = "The CSP must allow only self, the API origin, the Cognito domains and the GitHub API (desktop downloads)."
  }
  assert {
    condition     = strcontains(one(one(aws_cloudfront_response_headers_policy.security.security_headers_config).content_security_policy).content_security_policy, "https://cognito-idp.eu-north-1.amazonaws.com")
    error_message = "connect-src must allow the Cognito user pool API: the in-app sign-in calls it from the browser."
  }
  assert {
    condition     = one(one(aws_cloudfront_response_headers_policy.security.security_headers_config).strict_transport_security).access_control_max_age_sec >= 31536000 && one(one(aws_cloudfront_response_headers_policy.security.security_headers_config).frame_options).frame_option == "DENY"
    error_message = "HSTS for at least a year and frames denied."
  }
}

run "exact_api_origin_tightens_the_csp" {
  variables {
    api_connect_origin = "https://abc123.execute-api.eu-north-1.amazonaws.com"
  }
  assert {
    condition     = strcontains(one(one(aws_cloudfront_response_headers_policy.security.security_headers_config).content_security_policy).content_security_policy, "connect-src 'self' https://abc123.execute-api.eu-north-1.amazonaws.com ")
    error_message = "An exact API origin replaces the wildcard."
  }
}

run "custom_domain_enforces_tls_12" {
  variables {
    custom_domain_name     = "bets.example.com"
    custom_certificate_arn = "arn:aws:acm:us-east-1:123456789012:certificate/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
  }
  assert {
    condition     = one(aws_cloudfront_distribution.this.viewer_certificate).minimum_protocol_version == "TLSv1.2_2021" && one(aws_cloudfront_distribution.this.viewer_certificate).ssl_support_method == "sni-only"
    error_message = "A custom certificate must enforce TLS 1.2 or newer."
  }
  assert {
    condition     = output.web_origin == "https://bets.example.com"
    error_message = "The web origin follows the custom domain."
  }
}

run "domain_without_certificate_is_rejected" {
  command = plan
  variables {
    custom_domain_name = "bets.example.com"
  }
  expect_failures = [var.custom_certificate_arn]
}

run "no_waf_by_default" {
  assert {
    condition     = aws_cloudfront_distribution.this.web_acl_id == null
    error_message = "Without web_acl_arn the distribution has no web ACL."
  }
}

run "waf_web_acl_is_attached" {
  variables {
    web_acl_arn = "arn:aws:wafv2:us-east-1:123456789012:global/webacl/bet-ai-dev-web/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
  }
  assert {
    condition     = aws_cloudfront_distribution.this.web_acl_id == "arn:aws:wafv2:us-east-1:123456789012:global/webacl/bet-ai-dev-web/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
    error_message = "The web ACL ARN is passed to CloudFront."
  }
}

run "regional_web_acl_is_rejected" {
  command = plan
  variables {
    web_acl_arn = "arn:aws:wafv2:eu-north-1:123456789012:regional/webacl/bet-ai-dev-web/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
  }
  expect_failures = [var.web_acl_arn]
}
