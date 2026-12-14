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

  # Duplicate safety comes from the submit claim and the per-user advisory lock, not from this limit.
  # It only caps the load on Aurora and matches the queue's maximum_concurrency below.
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
# maximum_concurrency equals the reserved concurrency, so the pollers never start more invocations
# than the function may run and a burst of accepted bets waits in the queue instead of being throttled.
# A throttled message still counts as a receive and goes to the DLQ (maxReceiveCount 1). Nothing is
# placed twice, but the user then sees the bet stay "sending" (SUBMISSION_PENDING, stake held in
# exposure, tip blocked) until reconciliation closes it as FAILED. With the reconcile schedule
# DISABLED that needs a person (docs/OPERATIONS.md 2.3a).
resource "aws_lambda_event_source_mapping" "this" {
  event_source_arn        = aws_sqs_queue.this.arn
  function_name           = aws_lambda_function.this.arn
  batch_size              = 1
  function_response_types = ["ReportBatchItemFailures"]

  scaling_config {
    maximum_concurrency = var.reserved_concurrency
  }
}

# ---------- Scheduled reconciliation (status queries only, never a submit) ----------
# A separate, small Lambda that runs betai.services.reconcile_job.handler: it asks the adapter for
# the STATUS of every stale SUBMISSION_PENDING and every SUBMISSION_UNKNOWN intent. Its role has
# no secrets, no queue and no KMS rights: only the database login of the execution user.
resource "aws_iam_role" "reconcile" {
  name        = "${local.name}-reconcile"
  description = "bet-ai ${var.stage} reconciliation job: database login only, no secrets, no queues"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy_attachment" "reconcile_vpc_access" {
  role       = aws_iam_role.reconcile.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaVPCAccessExecutionRole"
}

resource "aws_iam_role_policy" "reconcile" {
  name = "reconcile"
  role = aws_iam_role.reconcile.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid      = "ConnectToDatabaseAsExecutionUser"
      Effect   = "Allow"
      Action   = ["rds-db:connect"]
      Resource = "arn:aws:rds-db:${var.region}:${local.account_id}:dbuser:${var.db_cluster_resource_id}/${var.db_user}"
    }]
  })
}

resource "aws_cloudwatch_log_group" "reconcile" {
  name              = "/aws/lambda/${local.name}-reconcile"
  retention_in_days = var.log_retention_days
}

# Does nothing until the real package is deployed. Never calls a bookmaker.
data "archive_file" "reconcile_placeholder" {
  type        = "zip"
  output_path = "${path.module}/.build/reconcile-placeholder.zip"

  source {
    filename = "index.py"
    content  = <<-PY
      import json


      def handler(event, context):
          print(json.dumps({"msg": "Reconciliation job not installed yet. Nothing was checked."}))
          return {"ok": True, "job": "reconcile", "lookedAt": 0}
    PY
  }
}

resource "aws_lambda_function" "reconcile" {
  function_name = "${local.name}-reconcile"
  description   = "bet-ai ${var.stage} reconciliation of unclear bets (status queries only)"
  role          = aws_iam_role.reconcile.arn
  runtime       = "python3.13"
  architectures = ["arm64"]
  handler       = local.use_placeholder ? "index.handler" : var.reconcile_handler
  memory_size   = 256
  timeout       = var.reconcile_timeout_seconds

  filename         = local.use_placeholder ? data.archive_file.reconcile_placeholder.output_path : var.zip_path
  source_code_hash = local.use_placeholder ? data.archive_file.reconcile_placeholder.output_base64sha256 : filebase64sha256(var.zip_path)

  # One run at a time. The code is also safe under concurrent runs (per-user lock), this is belt and braces.
  reserved_concurrent_executions = 1

  vpc_config {
    subnet_ids         = var.subnet_ids
    security_group_ids = [var.security_group_id]
  }

  logging_config {
    log_format = "JSON"
    log_group  = aws_cloudwatch_log_group.reconcile.name
  }

  environment {
    variables = {
      STAGE                 = var.stage
      DB_HOST               = var.db_host
      DB_NAME               = var.db_name
      DB_USER               = var.db_user
      DB_REGION             = var.region
      RECONCILE_BATCH_LIMIT = tostring(var.reconcile_batch_limit)
      LOG_LEVEL             = var.log_level
    }
  }

  depends_on = [aws_iam_role_policy_attachment.reconcile_vpc_access, aws_iam_role_policy.reconcile]
}

# EventBridge Scheduler invokes Lambda asynchronously, and Lambda retries a failed asynchronous run
# twice by default. Switch that off: a failed run alarms and the next scheduled run is the retry.
resource "aws_lambda_function_event_invoke_config" "reconcile" {
  function_name                = aws_lambda_function.reconcile.function_name
  maximum_retry_attempts       = 0
  maximum_event_age_in_seconds = 300
}

resource "aws_iam_role" "reconcile_scheduler" {
  name        = "${local.name}-reconcile-scheduler"
  description = "bet-ai ${var.stage}: EventBridge Scheduler may invoke the reconciliation job and nothing else"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "scheduler.amazonaws.com" }
      Action    = "sts:AssumeRole"
      Condition = { StringEquals = { "aws:SourceAccount" = local.account_id } }
    }]
  })
}

resource "aws_iam_role_policy" "reconcile_scheduler" {
  name = "invoke-reconcile"
  role = aws_iam_role.reconcile_scheduler.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid      = "InvokeReconcileOnly"
      Effect   = "Allow"
      Action   = ["lambda:InvokeFunction"]
      Resource = aws_lambda_function.reconcile.arn
    }]
  })
}

# Created DISABLED. The owner switches it on with reconcile_schedule_enabled = true. While it runs,
# Aurora in dev and test cannot pause, so it costs money even when nothing is unclear.
resource "aws_scheduler_schedule" "reconcile" {
  name        = "${local.name}-reconcile"
  description = "Check the status of unclear bets (SUBMISSION_UNKNOWN). Never submits."
  state       = var.reconcile_schedule_enabled ? "ENABLED" : "DISABLED"

  schedule_expression = var.reconcile_schedule_expression

  flexible_time_window {
    mode = "OFF"
  }

  target {
    arn      = aws_lambda_function.reconcile.arn
    role_arn = aws_iam_role.reconcile_scheduler.arn
    input    = jsonencode({ job = "reconcile" })

    # No scheduler retries (delivery) and no Lambda async retries (aws_lambda_function_event_invoke_config
    # above): the next scheduled run is the retry, and a failed run alarms.
    retry_policy {
      maximum_retry_attempts       = 0
      maximum_event_age_in_seconds = 300
    }
  }
}
