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

mock_provider "archive" {}

variables {
  stage                   = "dev"
  region                  = "eu-north-1"
  subnet_ids              = ["subnet-aaaa1111", "subnet-bbbb2222"]
  security_group_id       = "sg-api00000000000000"
  zip_path                = "does-not-exist/api.zip"
  throttle_rate_limit     = 20
  throttle_burst_limit    = 40
  user_pool_id            = "eu-north-1_mockpool"
  user_pool_arn           = "arn:aws:cognito-idp:eu-north-1:123456789012:userpool/eu-north-1_mockpool"
  client_id               = "mockclientid"
  issuer_url              = "https://cognito-idp.eu-north-1.amazonaws.com/eu-north-1_mockpool"
  hosted_domain_url       = "https://bet-ai-dev.auth.eu-north-1.amazoncognito.com"
  web_origin              = "https://d111111abcdef8.cloudfront.net"
  web_bucket_name         = "bet-ai-dev-web-123456789012"
  db_host                 = "bet-ai-dev.cluster-abc.eu-north-1.rds.amazonaws.com"
  db_name                 = "betai"
  db_cluster_resource_id  = "cluster-ABCDEFGHIJKLMNOP"
  execution_queue_arn     = "arn:aws:sqs:eu-north-1:123456789012:bet-ai-dev-execution"
  execution_queue_url     = "https://sqs.eu-north-1.amazonaws.com/123456789012/bet-ai-dev-execution"
  queue_kms_key_arn       = "arn:aws:kms:eu-north-1:123456789012:key/11111111-2222-3333-4444-555555555555"
  bookmaker_secret_prefix = "bet-ai/dev/bookmaker/"
  bookmaker_kms_key_arn   = "arn:aws:kms:eu-north-1:123456789012:key/66666666-2222-3333-4444-555555555555"
  ai_queue_arn            = "arn:aws:sqs:eu-north-1:123456789012:bet-ai-dev-ai"
  ai_queue_url            = "https://sqs.eu-north-1.amazonaws.com/123456789012/bet-ai-dev-ai"
  ai_results_bucket_name  = "bet-ai-dev-ai-results-123456789012"
  ai_results_bucket_arn   = "arn:aws:s3:::bet-ai-dev-ai-results-123456789012"
  ai_secret_arns          = ["arn:aws:secretsmanager:eu-north-1:123456789012:secret:bet-ai/dev/ai/anthropic-AbCdEf", "arn:aws:secretsmanager:eu-north-1:123456789012:secret:bet-ai/dev/ai/openai-GhIjKl"]
  ai_secret_prefix        = "bet-ai/dev/ai/"
}

run "jwt_authorizer_exists_and_only_health_is_public" {
  assert {
    condition     = aws_apigatewayv2_authorizer.cognito.authorizer_type == "JWT"
    error_message = "A JWT authorizer must exist."
  }
  assert {
    condition     = one(aws_apigatewayv2_authorizer.cognito.jwt_configuration).issuer == "https://cognito-idp.eu-north-1.amazonaws.com/eu-north-1_mockpool" && one(aws_apigatewayv2_authorizer.cognito.jwt_configuration).audience == toset(["mockclientid"])
    error_message = "The authorizer must pin the Cognito issuer and the SPA client as audience."
  }
  assert {
    condition     = aws_apigatewayv2_route.health.route_key == "GET /v1/health" && aws_apigatewayv2_route.health.authorization_type == "NONE"
    error_message = "GET /v1/health is the public liveness route."
  }
  assert {
    condition = alltrue([
      for r in aws_apigatewayv2_route.protected :
      r.authorization_type == "JWT" && r.authorizer_id != null && startswith(r.route_key, "${split(" ", r.route_key)[0]} /v1/")
    ])
    error_message = "Every other /v1 route must use the JWT authorizer."
  }
  assert {
    condition = length([
      for r in concat([aws_apigatewayv2_route.health], values(aws_apigatewayv2_route.protected)) : r if r.authorization_type == "NONE"
    ]) == 1
    error_message = "Exactly one route (health) may be public."
  }
  assert {
    condition     = toset([for r in aws_apigatewayv2_route.protected : r.route_key]) == toset(["GET /v1/{proxy+}", "POST /v1/{proxy+}", "PATCH /v1/{proxy+}", "PUT /v1/{proxy+}", "DELETE /v1/{proxy+}"])
    error_message = "Protected routes are the five methods on /v1/{proxy+}."
  }
}

run "cors_throttling_and_access_logs" {
  assert {
    condition     = one(aws_apigatewayv2_api.this.cors_configuration).allow_origins == toset(["https://d111111abcdef8.cloudfront.net"]) && one(aws_apigatewayv2_api.this.cors_configuration).allow_credentials == false
    error_message = "CORS must allow only the web origin and no credentials."
  }
  assert {
    condition     = one(aws_apigatewayv2_api.this.cors_configuration).expose_headers == toset(["retry-after", "x-settings-warnings"])
    error_message = "CORS must expose Retry-After and x-settings-warnings so the web app can read them."
  }
  assert {
    condition     = aws_apigatewayv2_stage.default.default_route_settings[0].throttling_rate_limit == 20 && aws_apigatewayv2_stage.default.default_route_settings[0].throttling_burst_limit == 40
    error_message = "Throttling must be configured."
  }
  assert {
    condition     = length(aws_apigatewayv2_stage.default.access_log_settings) == 1 && !strcontains(one(aws_apigatewayv2_stage.default.access_log_settings).format, "Authorization")
    error_message = "Access logs are on and never log headers or tokens."
  }
}

run "local_dev_origin_is_added_to_cors_only_when_asked" {
  variables {
    extra_cors_origins = ["http://localhost:5173"]
  }
  assert {
    condition     = contains(one(aws_apigatewayv2_api.this.cors_configuration).allow_origins, "http://localhost:5173")
    error_message = "The extra origin must be allowed."
  }
}

run "lambda_runtime_environment_and_placeholder" {
  assert {
    condition     = aws_lambda_function.this.runtime == "python3.13" && one(aws_lambda_function.this.architectures) == "arm64"
    error_message = "The API runs on python3.13 arm64."
  }
  assert {
    condition     = aws_lambda_function.this.handler == "index.handler"
    error_message = "Without a zip the placeholder handler is used (the real handler is betai.api.lambda_handler.handler)."
  }
  assert {
    condition = toset(keys(aws_lambda_function.this.environment[0].variables)) == toset([
      "AUTH_MODE", "COGNITO_USER_POOL_ID", "COGNITO_CLIENT_ID", "DB_HOST", "DB_NAME", "DB_USER", "DB_REGION",
      "WEB_ORIGIN", "SEED_DEMO", "LOG_LEVEL", "STAGE", "EXECUTION_HANDOFF", "EXECUTION_QUEUE_URL",
      "AI_MODE", "AI_QUEUE_URL", "AI_RESULTS_BUCKET",
    ])
    error_message = "Environment variable names must match docs/MIGRATION_PYTHON_TERRAFORM.md (plus EXECUTION_HANDOFF and EXECUTION_QUEUE_URL)."
  }
  assert {
    condition     = aws_lambda_function.this.environment[0].variables["EXECUTION_HANDOFF"] == "queue" && aws_lambda_function.this.environment[0].variables["EXECUTION_QUEUE_URL"] == var.execution_queue_url
    error_message = "On AWS accepted paper bets are handed to the execution queue (intent id only), never placed inside the API."
  }
  assert {
    condition     = aws_lambda_function.this.environment[0].variables["AUTH_MODE"] == "cognito-gateway" && aws_lambda_function.this.environment[0].variables["STAGE"] == "dev" && aws_lambda_function.this.environment[0].variables["SEED_DEMO"] == "false"
    error_message = "AUTH_MODE is cognito-gateway (claims verified by API Gateway, no JWKS fetch), never dev, in AWS."
  }
  assert {
    condition     = !contains(keys(aws_lambda_function.this.environment[0].variables), "DATABASE_URL")
    error_message = "DATABASE_URL is for local development only."
  }
}

run "api_role_has_only_database_login_and_queue_send_and_cannot_read_bookmaker_secrets" {
  assert {
    condition = alltrue([
      for s in jsondecode(aws_iam_role_policy.this.policy).Statement :
      s.Effect == "Deny" || !anytrue([for a in s.Action : startswith(a, "secretsmanager:")])
    ])
    error_message = "The API role must never be allowed any Secrets Manager action."
  }
  assert {
    condition     = length([for s in jsondecode(aws_iam_role_policy.this.policy).Statement : s if s.Effect == "Allow" && contains(s.Action, "rds-db:connect")]) == 1
    error_message = "The API role connects to the database through IAM auth."
  }
  assert {
    condition     = alltrue([for s in jsondecode(aws_iam_role_policy.this.policy).Statement : !strcontains(jsonencode(s.Action), "*") if s.Effect == "Allow"])
    error_message = "Allowed actions must not contain wildcards."
  }
  assert {
    condition     = length([for s in jsondecode(aws_iam_role_policy.this.policy).Statement : s if s.Effect == "Deny" && contains(s.Action, "secretsmanager:*")]) == 1
    error_message = "An explicit deny on bookmaker secrets must exist."
  }
  assert {
    condition     = aws_iam_role.this.name == "bet-ai-dev-api"
    error_message = "The role name must match the ARN passed to the execution module."
  }
}

run "runtime_config_for_the_spa_is_written_without_secrets" {
  assert {
    condition     = aws_s3_object.web_config.key == "config.json" && aws_s3_object.web_config.cache_control == "no-cache"
    error_message = "config.json must not be cached."
  }
  assert {
    condition     = strcontains(aws_s3_object.web_config.content, "\"mode\":\"cognito\"") && !strcontains(lower(aws_s3_object.web_config.content), "secret")
    error_message = "The runtime config uses Cognito and holds no secret."
  }
}

run "lambda_is_only_reachable_through_the_authorizer" {
  assert {
    condition     = aws_lambda_permission.apigw.principal == "apigateway.amazonaws.com" && aws_lambda_permission.apigw.action == "lambda:InvokeFunction" && startswith(aws_lambda_permission.apigw.source_arn, aws_apigatewayv2_api.this.execution_arn)
    error_message = "Only this HTTP API may invoke the API Lambda (ADR 0016: the gateway is the trust boundary)."
  }
  assert {
    condition     = aws_apigatewayv2_integration.lambda.integration_type == "AWS_PROXY" && aws_apigatewayv2_integration.lambda.payload_format_version == "2.0"
    error_message = "Payload format 2.0 carries requestContext.authorizer.jwt.claims."
  }
  assert {
    condition     = one(aws_apigatewayv2_authorizer.cognito.jwt_configuration).audience == toset(["mockclientid"]) && contains(aws_apigatewayv2_authorizer.cognito.identity_sources, "$request.header.Authorization")
    error_message = "The authorizer reads the Authorization header and uses the app client id as audience (valid for Cognito access tokens)."
  }
}

run "identity_function_is_protected_and_least_privilege" {
  assert {
    condition = toset([for r in aws_apigatewayv2_route.identity : r.route_key]) == toset([
      "GET /v1/admin/identity/{proxy+}", "POST /v1/admin/identity/{proxy+}", "PATCH /v1/admin/identity/{proxy+}", "DELETE /v1/admin/identity/{proxy+}"
    ])
    error_message = "The identity function serves only GET, POST, PATCH (rename) and DELETE under /v1/admin/identity."
  }
  assert {
    condition     = alltrue([for r in aws_apigatewayv2_route.identity : r.authorization_type == "JWT" && r.authorizer_id != null])
    error_message = "The identity routes must use the JWT authorizer."
  }
  assert {
    condition     = length(aws_lambda_function.identity.vpc_config) == 0
    error_message = "The identity function runs outside the VPC (it must reach Cognito) and has no database."
  }
  assert {
    condition     = !contains(keys(one(aws_lambda_function.identity.environment).variables), "DB_HOST")
    error_message = "The identity function gets no database settings."
  }
  assert {
    condition     = jsondecode(aws_iam_role_policy.identity.policy).Statement[0].Resource == "arn:aws:cognito-idp:eu-north-1:123456789012:userpool/eu-north-1_mockpool"
    error_message = "Cognito user calls are limited to this one user pool."
  }
}

run "identity_function_may_rename_a_sign_in" {
  assert {
    condition     = contains(jsondecode(aws_iam_role_policy.identity.policy).Statement[0].Action, "cognito-idp:AdminUpdateUserAttributes")
    error_message = "Rename needs cognito-idp:AdminUpdateUserAttributes on the user pool."
  }
}

run "ai_analyst_api_side_queues_jobs_and_reads_results_but_holds_no_key" {
  assert {
    condition     = aws_lambda_function.this.environment[0].variables["AI_MODE"] == "queue" && aws_lambda_function.this.environment[0].variables["AI_QUEUE_URL"] == var.ai_queue_url
    error_message = "On AWS the API hands AI jobs to the AI queue; it never calls a model provider itself (no internet route)."
  }
  assert {
    condition     = length([for s in jsondecode(aws_iam_role_policy.this.policy).Statement : s if s.Effect == "Allow" && s.Resource == var.ai_queue_arn && contains(s.Action, "sqs:SendMessage")]) == 1
    error_message = "The API may send to the AI queue."
  }
  assert {
    condition     = length([for s in jsondecode(aws_iam_role_policy.this.policy).Statement : s if s.Effect == "Allow" && s.Resource == "${var.ai_results_bucket_arn}/results/*" && toset(s.Action) == toset(["s3:GetObject", "s3:DeleteObject"])]) == 1
    error_message = "The API may only read and delete AI results, nothing else in the bucket."
  }
}

run "ai_keys_function_writes_keys_never_reads_them" {
  assert {
    condition     = toset(keys(aws_apigatewayv2_route.ai_keys)) == toset(["GET /v1/admin/ai-keys", "POST /v1/admin/ai-keys/{provider}", "DELETE /v1/admin/ai-keys/{provider}"])
    error_message = "The AI keys function serves exactly three routes."
  }
  assert {
    condition     = alltrue([for r in aws_apigatewayv2_route.ai_keys : r.authorization_type == "JWT" && r.authorizer_id != null])
    error_message = "The AI keys routes must use the JWT authorizer."
  }
  assert {
    condition     = length(aws_lambda_function.ai_keys.vpc_config) == 0 && !contains(keys(one(aws_lambda_function.ai_keys.environment).variables), "DB_HOST")
    error_message = "The AI keys function runs outside the VPC and has no database."
  }
  assert {
    condition = alltrue([
      for s in jsondecode(aws_iam_role_policy.ai_keys.policy).Statement :
      s.Effect == "Deny" || !contains(s.Action, "secretsmanager:GetSecretValue")
    ])
    error_message = "The AI keys function must never be allowed to read a key."
  }
  assert {
    condition     = length([for s in jsondecode(aws_iam_role_policy.ai_keys.policy).Statement : s if s.Effect == "Deny" && contains(s.Action, "secretsmanager:GetSecretValue")]) == 1
    error_message = "An explicit Deny on reading keys must exist."
  }
  assert {
    condition     = toset(jsondecode(aws_iam_role_policy.ai_keys.policy).Statement[0].Resource) == toset(var.ai_secret_arns)
    error_message = "Writing is limited to exactly the two AI key secrets."
  }
  assert {
    condition     = length([for s in jsondecode(aws_iam_role_policy.ai_keys.policy).Statement : s if s.Effect == "Allow" && contains(s.Action, "s3:PutObject") && s.Resource == "${var.ai_results_bucket_arn}/status/*"]) == 1
    error_message = "The AI keys function may write only the key state files."
  }
  assert {
    condition     = length([for s in jsondecode(aws_iam_role_policy.this.policy).Statement : s if s.Effect == "Deny" && contains(s.Action, "secretsmanager:GetSecretValue") && toset(s.Resource) == toset(var.ai_secret_arns)]) == 1
    error_message = "The API role has an explicit Deny on the two AI keys."
  }
}
