locals {
  name            = "bet-ai-${var.stage}"
  use_placeholder = var.zip_path == "" ? true : !fileexists(var.zip_path)
}

# ---------- Dead-letter queue for failed schedule invocations ----------
resource "aws_sqs_queue" "dlq" {
  name                              = "${local.name}-ingestion-dlq"
  message_retention_seconds         = 14 * 24 * 3600
  kms_master_key_id                 = var.queue_kms_key_arn
  kms_data_key_reuse_period_seconds = 3600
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

# ---------- Worker Lambda (placeholder until Stage 2) ----------
resource "aws_iam_role" "worker" {
  name        = "${local.name}-ingestion-worker"
  description = "bet-ai ${var.stage} ingestion worker. No bookmaker access, no database access until Stage 2."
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
  role       = aws_iam_role.worker.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaVPCAccessExecutionRole"
}

resource "aws_cloudwatch_log_group" "worker" {
  name              = "/aws/lambda/${local.name}-ingestion-worker"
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
          print(json.dumps({"msg": "Ingestion worker not installed yet (Stage 2). Nothing was fetched.", "event": event}))
          return {"status": "NOOP"}
    PY
  }
}

resource "aws_lambda_function" "worker" {
  function_name = "${local.name}-ingestion-worker"
  description   = "bet-ai ${var.stage} ingestion worker (placeholder until Stage 2)"
  role          = aws_iam_role.worker.arn
  runtime       = "python3.13"
  architectures = ["arm64"]
  handler       = local.use_placeholder ? "index.handler" : var.handler
  memory_size   = 256
  timeout       = 60

  filename         = local.use_placeholder ? data.archive_file.placeholder.output_path : var.zip_path
  source_code_hash = local.use_placeholder ? data.archive_file.placeholder.output_base64sha256 : filebase64sha256(var.zip_path)

  vpc_config {
    subnet_ids         = var.subnet_ids
    security_group_ids = [var.security_group_id]
  }

  logging_config {
    log_format = "JSON"
    log_group  = aws_cloudwatch_log_group.worker.name
  }

  environment {
    variables = {
      STAGE     = var.stage
      LOG_LEVEL = "INFO"
    }
  }

  depends_on = [aws_iam_role_policy_attachment.vpc_access]
}

# ---------- EventBridge Scheduler ----------
resource "aws_iam_role" "scheduler" {
  name        = "${local.name}-ingestion-scheduler"
  description = "bet-ai ${var.stage}: EventBridge Scheduler may invoke the worker and write to the ingestion DLQ"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "scheduler.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy" "scheduler" {
  name = "invoke-worker"
  role = aws_iam_role.scheduler.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "InvokeWorker"
        Effect   = "Allow"
        Action   = ["lambda:InvokeFunction"]
        Resource = aws_lambda_function.worker.arn
      },
      {
        Sid      = "WriteDeadLetters"
        Effect   = "Allow"
        Action   = ["sqs:SendMessage"]
        Resource = aws_sqs_queue.dlq.arn
      },
      {
        Sid      = "EncryptDeadLetters"
        Effect   = "Allow"
        Action   = ["kms:GenerateDataKey", "kms:Decrypt"]
        Resource = var.queue_kms_key_arn
      },
    ]
  })
}

resource "aws_scheduler_schedule_group" "this" {
  name = "${local.name}-ingestion"
}

# Created DISABLED. Stage 2 enables them (schedules_enabled = true) once the real worker exists.
resource "aws_scheduler_schedule" "this" {
  for_each = var.schedules

  name        = "${local.name}-${each.key}"
  group_name  = aws_scheduler_schedule_group.this.name
  description = "${each.value.description} (disabled until Stage 2)"
  state       = var.schedules_enabled ? "ENABLED" : "DISABLED"

  schedule_expression = each.value.expression

  flexible_time_window {
    mode = "OFF"
  }

  target {
    arn      = aws_lambda_function.worker.arn
    role_arn = aws_iam_role.scheduler.arn
    input    = jsonencode({ job = each.key })

    # Reading data is safe to retry, unlike placing a bet.
    retry_policy {
      maximum_retry_attempts       = 2
      maximum_event_age_in_seconds = 3600
    }

    dead_letter_config {
      arn = aws_sqs_queue.dlq.arn
    }
  }
}
