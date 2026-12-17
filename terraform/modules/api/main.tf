data "aws_caller_identity" "current" {}

locals {
  name            = "bet-ai-${var.stage}"
  account_id      = data.aws_caller_identity.current.account_id
  role_name       = "${local.name}-api"
  cors_origins    = concat([var.web_origin], var.extra_cors_origins)
  use_placeholder = !fileexists(var.zip_path)
  secret_arn_glob = "arn:aws:secretsmanager:${var.region}:${local.account_id}:secret:${var.bookmaker_secret_prefix}*"
}

# ---------- API role: database login for its own user, send to the execution queue, nothing else ----------
resource "aws_iam_role" "this" {
  name        = local.role_name
  description = "bet-ai ${var.stage} dashboard API. No access to bookmaker secrets."
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy_attachment" "vpc_access" {
  role       = aws_iam_role.this.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaVPCAccessExecutionRole"
}

resource "aws_iam_role_policy" "this" {
  name = "api"
  role = aws_iam_role.this.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "ConnectToDatabaseAsAppUser"
        Effect   = "Allow"
        Action   = ["rds-db:connect"]
        Resource = "arn:aws:rds-db:${var.region}:${local.account_id}:dbuser:${var.db_cluster_resource_id}/${var.db_user}"
      },
      {
        Sid      = "SendBetMessagesToExecutionQueue"
        Effect   = "Allow"
        Action   = ["sqs:SendMessage", "sqs:GetQueueAttributes", "sqs:GetQueueUrl"]
        Resource = var.execution_queue_arn
      },
      {
        Sid      = "EncryptQueueMessages"
        Effect   = "Allow"
        Action   = ["kms:GenerateDataKey", "kms:Decrypt"]
        Resource = var.queue_kms_key_arn
      },
      {
        # AI analyst (ADR 0020): the API only queues a job and reads the result. It never holds an AI key.
        Sid      = "SendAiJobs"
        Effect   = "Allow"
        Action   = ["sqs:SendMessage", "sqs:GetQueueAttributes", "sqs:GetQueueUrl"]
        Resource = var.ai_queue_arn
      },
      {
        Sid      = "ReadAndDeleteAiResults"
        Effect   = "Allow"
        Action   = ["s3:GetObject", "s3:DeleteObject"]
        Resource = "${var.ai_results_bucket_arn}/results/*"
      },
      {
        # Whether each provider has a key ({"set": true} or false), written by the AI keys function.
        Sid      = "ReadAiKeyState"
        Effect   = "Allow"
        Action   = ["s3:GetObject"]
        Resource = "${var.ai_results_bucket_arn}/status/*"
      },
      {
        # Without ListBucket a missing result answers 403 instead of 404 (the job is still running).
        Sid       = "SeeWhichAiResultsExist"
        Effect    = "Allow"
        Action    = ["s3:ListBucket"]
        Resource  = var.ai_results_bucket_arn
        Condition = { StringLike = { "s3:prefix" = ["results/*", "status/*"] } }
      },
      {
        # Defense in depth: even if a broad policy is attached later, the API can never read these.
        Sid      = "DenyBookmakerSecrets"
        Effect   = "Deny"
        Action   = ["secretsmanager:*", "kms:Decrypt", "kms:GenerateDataKey"]
        Resource = [local.secret_arn_glob, var.bookmaker_kms_key_arn]
      },
      {
        # The API never holds an AI key either (ADR 0020).
        Sid      = "DenyAiKeys"
        Effect   = "Deny"
        Action   = ["secretsmanager:GetSecretValue", "secretsmanager:PutSecretValue", "secretsmanager:DescribeSecret"]
        Resource = var.ai_secret_arns
      },
    ]
  })
}

# ---------- API Lambda ----------
resource "aws_cloudwatch_log_group" "function" {
  name              = "/aws/lambda/${local.name}-api"
  retention_in_days = var.log_retention_days
}

data "archive_file" "placeholder" {
  type        = "zip"
  output_path = "${path.module}/.build/placeholder.zip"

  source {
    filename = "index.py"
    content  = <<-PY
      import json


      def handler(event, context):
          body = {"error": {"code": "NOT_DEPLOYED", "message": "The app server is not installed yet. Build backend/dist/api.zip and apply again."}}
          return {"statusCode": 503, "headers": {"content-type": "application/json", "cache-control": "no-store"}, "body": json.dumps(body)}
    PY
  }
}

resource "aws_lambda_function" "this" {
  function_name = "${local.name}-api"
  description   = "bet-ai ${var.stage} Dashboard API"
  role          = aws_iam_role.this.arn
  runtime       = "python3.13"
  architectures = ["arm64"]
  handler       = local.use_placeholder ? "index.handler" : var.handler
  memory_size   = var.memory_mb
  timeout       = 29

  filename         = local.use_placeholder ? data.archive_file.placeholder.output_path : var.zip_path
  source_code_hash = local.use_placeholder ? data.archive_file.placeholder.output_base64sha256 : filebase64sha256(var.zip_path)

  vpc_config {
    subnet_ids         = var.subnet_ids
    security_group_ids = [var.security_group_id]
  }

  logging_config {
    log_format = "JSON"
    log_group  = aws_cloudwatch_log_group.function.name
  }

  # Names are shared by backend, Terraform and docs (docs/MIGRATION_PYTHON_TERRAFORM.md, "Interfaces").
  # DATABASE_URL is for local development only and is deliberately absent.
  environment {
    variables = {
      # API Gateway verifies the token; the Lambda trusts the gateway claims and has no internet route
      # for the JWKS. docs/DECISIONS/0016-gateway-verified-claims.md
      AUTH_MODE            = "cognito-gateway"
      COGNITO_USER_POOL_ID = var.user_pool_id
      COGNITO_CLIENT_ID    = var.client_id
      DB_HOST              = var.db_host
      DB_NAME              = var.db_name
      DB_USER              = var.db_user
      DB_REGION            = var.region
      WEB_ORIGIN           = var.web_origin
      SEED_DEMO            = "false"
      LOG_LEVEL            = var.log_level
      STAGE                = var.stage
      # Not in the shared list: accepted paper bets go to the execution queue (intent id only) and
      # the execution Lambda places them. backend/src/betai/api/config.py refuses queue without a URL.
      EXECUTION_HANDOFF   = "queue"
      EXECUTION_QUEUE_URL = var.execution_queue_url
      # The optional AI analyst (ADR 0020): jobs go to the AI queue, answers come back through S3.
      AI_MODE           = "queue"
      AI_QUEUE_URL      = var.ai_queue_url
      AI_RESULTS_BUCKET = var.ai_results_bucket_name
    }
  }

  depends_on = [aws_iam_role_policy_attachment.vpc_access, aws_iam_role_policy.this]
}

# ---------- HTTP API ----------
resource "aws_cloudwatch_log_group" "access" {
  name              = "/aws/apigateway/${local.name}-api"
  retention_in_days = var.log_retention_days
}

resource "aws_apigatewayv2_api" "this" {
  name          = local.name
  description   = "bet-ai ${var.stage} Dashboard API"
  protocol_type = "HTTP"

  cors_configuration {
    allow_origins = local.cors_origins
    allow_methods = ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"]
    allow_headers = ["authorization", "content-type", "idempotency-key", "x-request-id"]
    # The gateway answers CORS itself, so the app's expose_headers are not used on AWS.
    # These response headers must be listed here for the browser to read them.
    expose_headers    = ["retry-after", "x-settings-warnings"]
    allow_credentials = false
    max_age           = 3600
  }
}

resource "aws_apigatewayv2_stage" "default" {
  api_id      = aws_apigatewayv2_api.this.id
  name        = "$default"
  auto_deploy = true

  default_route_settings {
    throttling_rate_limit  = var.throttle_rate_limit
    throttling_burst_limit = var.throttle_burst_limit
  }

  access_log_settings {
    destination_arn = aws_cloudwatch_log_group.access.arn
    # No headers, no tokens, no bodies: only request metadata.
    format = jsonencode({
      requestId        = "$context.requestId"
      time             = "$context.requestTime"
      method           = "$context.httpMethod"
      path             = "$context.path"
      routeKey         = "$context.routeKey"
      status           = "$context.status"
      latencyMs        = "$context.responseLatency"
      integrationError = "$context.integrationErrorMessage"
      authorizerError  = "$context.authorizer.error"
      sourceIp         = "$context.identity.sourceIp"
    })
  }
}

resource "aws_apigatewayv2_integration" "lambda" {
  api_id                 = aws_apigatewayv2_api.this.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.this.invoke_arn
  integration_method     = "POST"
  payload_format_version = "2.0"
}

# Cognito ACCESS tokens carry `client_id` (not `aud`). For HTTP API JWT authorizers, AWS documents that
# `aud` or `client_id` must match one of the `audience` entries (client_id is checked when `aud` is absent),
# `iss` must equal `issuer`, and `exp` must be in the future. So the app client id as audience validates
# access tokens. An ID token (aud = client id) would also pass here; the Lambda rejects it because it
# re-checks token_use == "access".
# https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-jwt-authorizer.html
resource "aws_apigatewayv2_authorizer" "cognito" {
  api_id           = aws_apigatewayv2_api.this.id
  name             = "cognito"
  authorizer_type  = "JWT"
  identity_sources = ["$request.header.Authorization"]

  jwt_configuration {
    issuer   = var.issuer_url
    audience = [var.client_id]
  }
}

# Public: liveness only.
resource "aws_apigatewayv2_route" "health" {
  api_id             = aws_apigatewayv2_api.this.id
  route_key          = "GET /v1/health"
  target             = "integrations/${aws_apigatewayv2_integration.lambda.id}"
  authorization_type = "NONE"
}

# Everything else under /v1 needs a valid Cognito token. OPTIONS is answered by the CORS preflight.
resource "aws_apigatewayv2_route" "protected" {
  for_each = toset(["GET", "POST", "PATCH", "PUT", "DELETE"])

  api_id             = aws_apigatewayv2_api.this.id
  route_key          = "${each.key} /v1/{proxy+}"
  target             = "integrations/${aws_apigatewayv2_integration.lambda.id}"
  authorization_type = "JWT"
  authorizer_id      = aws_apigatewayv2_authorizer.cognito.id
}

resource "aws_lambda_permission" "apigw" {
  statement_id  = "AllowHttpApiInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.this.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.this.execution_arn}/*/*"
}

# ---------- Identity function: who may sign in ----------
# The API runs in a private network with no route to Cognito, so creating, turning off and deleting
# sign-ins is done by this second function. It runs outside the network, has no database access and
# can only call the few user calls below on this one pool. It checks again that the caller is in the
# `admin` group (backend/src/betai/admin_identity/handler.py). It reuses the API's code package.
resource "aws_iam_role" "identity" {
  name        = "${local.name}-admin-identity"
  description = "bet-ai ${var.stage} admin identity function. Cognito user calls on one pool, nothing else."
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_cloudwatch_log_group" "identity" {
  name              = "/aws/lambda/${local.name}-admin-identity"
  retention_in_days = var.log_retention_days
}

resource "aws_iam_role_policy" "identity" {
  name = "identity"
  role = aws_iam_role.identity.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "ManageSignIns"
        Effect   = "Allow"
        Action   = ["cognito-idp:ListUsers", "cognito-idp:ListUsersInGroup", "cognito-idp:AdminCreateUser", "cognito-idp:AdminGetUser", "cognito-idp:AdminUpdateUserAttributes", "cognito-idp:AdminDisableUser", "cognito-idp:AdminEnableUser", "cognito-idp:AdminDeleteUser"]
        Resource = var.user_pool_arn
      },
      {
        Sid      = "WriteOwnLogs"
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "${aws_cloudwatch_log_group.identity.arn}:*"
      },
    ]
  })
}

resource "aws_lambda_function" "identity" {
  function_name = "${local.name}-admin-identity"
  description   = "bet-ai ${var.stage} administrator sign-in management (Cognito)"
  role          = aws_iam_role.identity.arn
  runtime       = "python3.13"
  architectures = ["arm64"]
  handler       = local.use_placeholder ? "index.handler" : "betai.admin_identity.handler.handler"
  memory_size   = 256
  timeout       = 15

  filename         = local.use_placeholder ? data.archive_file.placeholder.output_path : var.zip_path
  source_code_hash = local.use_placeholder ? data.archive_file.placeholder.output_base64sha256 : filebase64sha256(var.zip_path)

  logging_config {
    log_format = "JSON"
    log_group  = aws_cloudwatch_log_group.identity.name
  }

  environment {
    variables = {
      COGNITO_USER_POOL_ID = var.user_pool_id
      COGNITO_CLIENT_ID    = var.client_id
    }
  }

  depends_on = [aws_iam_role_policy.identity]
}

resource "aws_apigatewayv2_integration" "identity" {
  api_id                 = aws_apigatewayv2_api.this.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.identity.invoke_arn
  integration_method     = "POST"
  payload_format_version = "2.0"
}

# More specific than /v1/{proxy+}, so API Gateway sends these to the identity function.
resource "aws_apigatewayv2_route" "identity" {
  for_each = toset(["GET", "POST", "PATCH", "DELETE"])

  api_id             = aws_apigatewayv2_api.this.id
  route_key          = "${each.key} /v1/admin/identity/{proxy+}"
  target             = "integrations/${aws_apigatewayv2_integration.identity.id}"
  authorization_type = "JWT"
  authorizer_id      = aws_apigatewayv2_authorizer.cognito.id
}

resource "aws_lambda_permission" "identity" {
  statement_id  = "AllowHttpApiInvokeIdentity"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.identity.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.this.execution_arn}/*/*"
}

# ---------- AI keys function: the administrator writes a provider key, nobody reads it back ----------
# Same pattern as the identity function: outside the VPC, no database, re-checks the `admin` group
# (backend/src/betai/ai/keys_admin.py). It may only write, describe and tag the two AI key secrets.
# There is no secretsmanager:GetSecretValue here, so a key is never shown again.
resource "aws_iam_role" "ai_keys" {
  name        = "${local.name}-ai-keys"
  description = "bet-ai ${var.stage} AI keys function. Writes and tags the two AI key secrets, never reads them."
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_cloudwatch_log_group" "ai_keys" {
  name              = "/aws/lambda/${local.name}-ai-keys"
  retention_in_days = var.log_retention_days
}

resource "aws_iam_role_policy" "ai_keys" {
  name = "ai-keys"
  role = aws_iam_role.ai_keys.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "WriteTheTwoAiKeys"
        Effect   = "Allow"
        Action   = ["secretsmanager:PutSecretValue", "secretsmanager:DescribeSecret", "secretsmanager:TagResource", "secretsmanager:UpdateSecretVersionStage"]
        Resource = var.ai_secret_arns
      },
      {
        # Only "set" or "not set" per provider, so the API can say so in Settings. Never a key.
        Sid      = "PublishKeyState"
        Effect   = "Allow"
        Action   = ["s3:PutObject"]
        Resource = "${var.ai_results_bucket_arn}/status/*"
      },
      {
        Sid      = "NeverReadAKey"
        Effect   = "Deny"
        Action   = ["secretsmanager:GetSecretValue"]
        Resource = "*"
      },
      {
        Sid      = "WriteOwnLogs"
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "${aws_cloudwatch_log_group.ai_keys.arn}:*"
      },
    ]
  })
}

resource "aws_lambda_function" "ai_keys" {
  function_name = "${local.name}-ai-keys"
  description   = "bet-ai ${var.stage} administrator: AI provider keys (write only)"
  role          = aws_iam_role.ai_keys.arn
  runtime       = "python3.13"
  architectures = ["arm64"]
  handler       = local.use_placeholder ? "index.handler" : "betai.ai.keys_admin.handler"
  memory_size   = 256
  timeout       = 15

  filename         = local.use_placeholder ? data.archive_file.placeholder.output_path : var.zip_path
  source_code_hash = local.use_placeholder ? data.archive_file.placeholder.output_base64sha256 : filebase64sha256(var.zip_path)

  logging_config {
    log_format = "JSON"
    log_group  = aws_cloudwatch_log_group.ai_keys.name
  }

  environment {
    variables = {
      COGNITO_USER_POOL_ID = var.user_pool_id
      COGNITO_CLIENT_ID    = var.client_id
      AI_SECRET_PREFIX     = var.ai_secret_prefix
      AI_RESULTS_BUCKET    = var.ai_results_bucket_name
    }
  }

  depends_on = [aws_iam_role_policy.ai_keys]
}

resource "aws_apigatewayv2_integration" "ai_keys" {
  api_id                 = aws_apigatewayv2_api.this.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.ai_keys.invoke_arn
  integration_method     = "POST"
  payload_format_version = "2.0"
}

# More specific than /v1/{proxy+}, so API Gateway sends these to the AI keys function.
resource "aws_apigatewayv2_route" "ai_keys" {
  for_each = toset(["GET /v1/admin/ai-keys", "POST /v1/admin/ai-keys/{provider}", "DELETE /v1/admin/ai-keys/{provider}"])

  api_id             = aws_apigatewayv2_api.this.id
  route_key          = each.key
  target             = "integrations/${aws_apigatewayv2_integration.ai_keys.id}"
  authorization_type = "JWT"
  authorizer_id      = aws_apigatewayv2_authorizer.cognito.id
}

resource "aws_lambda_permission" "ai_keys" {
  statement_id  = "AllowHttpApiInvokeAiKeys"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.ai_keys.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.this.execution_arn}/*/*"
}

# ---------- Runtime config for the SPA ----------
# Written here (not in the web module) because only this module knows the API URL and the Cognito ids.
resource "aws_s3_object" "web_config" {
  bucket        = var.web_bucket_name
  key           = "config.json"
  content_type  = "application/json"
  cache_control = "no-cache"
  content = jsonencode({
    stage      = var.stage
    apiBaseUrl = aws_apigatewayv2_api.this.api_endpoint
    auth = {
      mode         = "cognito"
      region       = var.region
      userPoolId   = var.user_pool_id
      clientId     = var.client_id
      hostedDomain = var.hosted_domain_url
      redirectPath = "/auth/callback"
    }
  })
}
