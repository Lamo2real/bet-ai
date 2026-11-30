data "aws_caller_identity" "current" {}

locals {
  name             = "bet-ai-${var.stage}"
  account_id       = data.aws_caller_identity.current.account_id
  role_name        = "${local.name}-execution"
  role_arn_known   = "arn:aws:iam::${local.account_id}:role/${local.role_name}"
  bookmaker_prefix = "bet-ai/${var.stage}/bookmaker/"
  secret_arn_glob  = "arn:aws:secretsmanager:${var.region}:${local.account_id}:secret:${local.bookmaker_prefix}*"
  use_placeholder  = !fileexists(var.zip_path)
}

# ---------- Queue encryption key (also used by the ingestion dead-letter queue) ----------
resource "aws_kms_key" "queues" {
  description             = "bet-ai ${var.stage}: encrypts SQS queues"
  enable_key_rotation     = true
  deletion_window_in_days = var.protect_data ? 30 : 7
}

resource "aws_kms_alias" "queues" {
  name          = "alias/${local.name}-queues"
  target_key_id = aws_kms_key.queues.key_id
}

# ---------- Execution queue and dead-letter queue ----------
resource "aws_sqs_queue" "dlq" {
  name                              = "${local.name}-execution-dlq"
  message_retention_seconds         = 14 * 24 * 3600
  kms_master_key_id                 = aws_kms_key.queues.arn
  kms_data_key_reuse_period_seconds = 3600
}

resource "aws_sqs_queue" "this" {
  name = "${local.name}-execution"
  # At least 6 times the Lambda timeout (AWS guidance for Lambda event sources).
  visibility_timeout_seconds        = var.timeout_seconds * 6
  message_retention_seconds         = 24 * 3600
  kms_master_key_id                 = aws_kms_key.queues.arn
  kms_data_key_reuse_period_seconds = 3600

  # maxReceiveCount 1: a bet message is tried ONCE. If it fails or times out it goes to the DLQ
  # for human review and reconciliation. Never a blind retry that could place a bet twice.
  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.dlq.arn
    maxReceiveCount     = 1
  })
}

resource "aws_sqs_queue_redrive_allow_policy" "dlq" {
  queue_url = aws_sqs_queue.dlq.id
  redrive_allow_policy = jsonencode({
    redrivePermission = "byQueue"
    sourceQueueArns   = [aws_sqs_queue.this.arn]
  })
}

resource "aws_sqs_queue_policy" "this" {
  queue_url = aws_sqs_queue.this.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "DenyInsecureTransport"
        Effect    = "Deny"
        Principal = "*"
        Action    = "sqs:*"
        Resource  = aws_sqs_queue.this.arn
        Condition = { Bool = { "aws:SecureTransport" = "false" } }
      },
      {
        # A forged bet message is a threat (docs/SECURITY.md): only the API role may send.
        Sid       = "OnlyApiRoleMaySend"
        Effect    = "Deny"
        Principal = "*"
        Action    = "sqs:SendMessage"
        Resource  = aws_sqs_queue.this.arn
        Condition = { ArnNotEquals = { "aws:PrincipalArn" = var.api_role_arn } }
      },
    ]
  })
}

resource "aws_sqs_queue_policy" "dlq" {
  queue_url = aws_sqs_queue.dlq.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "DenyInsecureTransport"
      Effect    = "Deny"
      Principal = "*"
      Action    = "sqs:*"
      Resource  = aws_sqs_queue.dlq.arn
      Condition = { Bool = { "aws:SecureTransport" = "false" } }
    }]
  })
}

# ---------- Bookmaker credentials key ----------
# Besides the usual account-root statement, a Deny stops every principal except the execution
# role from decrypting anything under this key, so even an administrator cannot read the secrets.
resource "aws_kms_key" "bookmaker" {
  description             = "bet-ai ${var.stage}: encrypts bookmaker credentials (${local.bookmaker_prefix}* secrets)"
  enable_key_rotation     = true
  deletion_window_in_days = var.protect_data ? 30 : 7

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "EnableIamPolicies"
        Effect    = "Allow"
        Principal = { AWS = "arn:aws:iam::${local.account_id}:root" }
        Action    = "kms:*"
        Resource  = "*"
      },
      {
        Sid       = "OnlyExecutionRoleMayDecrypt"
        Effect    = "Deny"
        Principal = { AWS = "*" }
        Action    = ["kms:Decrypt"]
        Resource  = "*"
        Condition = { ArnNotEquals = { "aws:PrincipalArn" = local.role_arn_known } }
      },
    ]
  })
}

resource "aws_kms_alias" "bookmaker" {
  name          = "alias/${local.name}-bookmaker"
  target_key_id = aws_kms_key.bookmaker.key_id
}

# ---------- Execution role: the ONLY role allowed to read bookmaker secrets ----------
resource "aws_iam_role" "this" {
  name        = local.role_name
  description = "bet-ai ${var.stage} bet execution: the ONLY role allowed to read ${local.bookmaker_prefix}* secrets"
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
  name = "execution"
  role = aws_iam_role.this.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "ReadBookmakerSecretsOnly"
        Effect   = "Allow"
        Action   = ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"]
        Resource = local.secret_arn_glob
      },
      {
        Sid      = "DecryptBookmakerSecretsViaSecretsManager"
        Effect   = "Allow"
        Action   = ["kms:Decrypt"]
        Resource = aws_kms_key.bookmaker.arn
        Condition = {
          StringEquals = { "kms:ViaService" = "secretsmanager.${var.region}.amazonaws.com" }
        }
      },
      {
        Sid      = "ConnectToDatabaseAsExecutionUser"
        Effect   = "Allow"
        Action   = ["rds-db:connect"]
        Resource = "arn:aws:rds-db:${var.region}:${local.account_id}:dbuser:${var.db_cluster_resource_id}/${var.db_user}"
      },
      {
        Sid      = "ConsumeExecutionQueue"
        Effect   = "Allow"
        Action   = ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes", "sqs:ChangeMessageVisibility"]
        Resource = aws_sqs_queue.this.arn
      },
      {
        Sid      = "DecryptQueueMessages"
        Effect   = "Allow"
        Action   = ["kms:Decrypt"]
        Resource = aws_kms_key.queues.arn
      },
    ]
  })
}

# ---------- Execution Lambda ----------
resource "aws_cloudwatch_log_group" "this" {
  name              = "/aws/lambda/${local.name}-execution"
  retention_in_days = var.log_retention_days
}

# Fails every message on purpose: with maxReceiveCount 1 it lands in the DLQ and the DLQ alarm fires.
# Nothing is ever sent to a bookmaker by this placeholder.
data "archive_file" "placeholder" {
  type        = "zip"
  output_path = "${path.module}/.build/placeholder.zip"

  source {
    filename = "index.py"
    content  = <<-PY
      import json


      def handler(event, context):
          records = (event or {}).get("Records", [])
          print(json.dumps({"msg": "Execution service not installed yet. Moving messages to the dead-letter queue.", "count": len(records)}))
          return {"batchItemFailures": [{"itemIdentifier": r["messageId"]} for r in records]}
    PY
  }
}

resource "aws_lambda_function" "this" {
  function_name = "${local.name}-execution"
  description   = "bet-ai ${var.stage} bet execution service"
  role          = aws_iam_role.this.arn
  runtime       = "python3.13"
  architectures = ["arm64"]
  handler       = local.use_placeholder ? "index.handler" : var.handler
  memory_size   = var.memory_mb
  timeout       = var.timeout_seconds

  filename         = local.use_placeholder ? data.archive_file.placeholder.output_path : var.zip_path
  source_code_hash = local.use_placeholder ? data.archive_file.placeholder.output_base64sha256 : filebase64sha256(var.zip_path)

  # Strictly one bet at a time.
  reserved_concurrent_executions = var.reserved_concurrency

  vpc_config {
    subnet_ids         = var.subnet_ids
    security_group_ids = [var.security_group_id]
  }

  logging_config {
    log_format = "JSON"
    log_group  = aws_cloudwatch_log_group.this.name
  }

  environment {
    variables = {
      STAGE                   = var.stage
      DB_HOST                 = var.db_host
      DB_NAME                 = var.db_name
      DB_USER                 = var.db_user
      DB_REGION               = var.region
      BOOKMAKER_SECRET_PREFIX = local.bookmaker_prefix
      LOG_LEVEL               = var.log_level
    }
  }

  depends_on = [aws_iam_role_policy_attachment.vpc_access, aws_iam_role_policy.this]
}

# batch_size 1 and ReportBatchItemFailures: each bet message is its own invocation.
# maximum_concurrency is left unset (the minimum AWS allows is 2); the reserved concurrency of 1
# on the function is the real limit. A throttled message goes to the DLQ (maxReceiveCount 1), which is safe.
resource "aws_lambda_event_source_mapping" "this" {
  event_source_arn        = aws_sqs_queue.this.arn
  function_name           = aws_lambda_function.this.arn
  batch_size              = 1
  function_response_types = ["ReportBatchItemFailures"]
}
