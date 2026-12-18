# AI analyst (ADR 0020): the two empty key secrets, a queue, a small results bucket and the analyst
# Lambda. The analyst runs OUTSIDE the VPC because the API Lambda has no internet route (dev has no NAT
# gateway). It receives only the pick's fact sheet (and a person's question) on the queue, calls the
# chosen provider over HTTPS and writes the checked answer to the bucket. It has no database access, no
# bookmaker secrets and no adapter. Everything here is new: nothing existing is replaced or destroyed.
data "aws_caller_identity" "current" {}

locals {
  name          = "bet-ai-${var.stage}"
  account_id    = data.aws_caller_identity.current.account_id
  secret_prefix = "bet-ai/${var.stage}/ai/"
  providers     = toset(["anthropic", "openai"])
  bookmaker_arn = "arn:aws:secretsmanager:${var.region}:${local.account_id}:secret:${var.bookmaker_secret_prefix}*"
  use_zip       = fileexists(var.zip_path)
  # The AI keys function's role (made in modules/api, named the same way). Built from its name so the
  # two modules do not depend on each other.
  ai_keys_role_arn = "arn:aws:iam::${local.account_id}:role/${local.name}-ai-keys"
}

# ---------- Key secrets: created EMPTY. The administrator adds a key in the app ("AI keys"). ----------
resource "aws_secretsmanager_secret" "key" {
  for_each = local.providers

  name                    = "${local.secret_prefix}${each.key}"
  description             = "bet-ai ${var.stage}: ${each.key} API key for the AI analyst. Written only by the AI keys function, read only by the analyst."
  recovery_window_in_days = var.protect_data ? 30 : 7
}

# ---------- Queue and dead-letter queue ----------
# The dead-letter queue keeps a failed job (fact sheet and question) for one day only.
resource "aws_sqs_queue" "dlq" {
  name                              = "${local.name}-ai-dlq"
  message_retention_seconds         = 24 * 3600
  kms_master_key_id                 = var.queue_kms_key_arn
  kms_data_key_reuse_period_seconds = 3600
}

resource "aws_sqs_queue" "this" {
  name                       = "${local.name}-ai"
  visibility_timeout_seconds = var.timeout_seconds * 6
  # The API gives up on a job after 3 minutes and every job carries its own deadline, so a job that
  # waited longer than 5 minutes is never worth a paid model call.
  message_retention_seconds         = 300
  kms_master_key_id                 = var.queue_kms_key_arn
  kms_data_key_reuse_period_seconds = 3600

  # maxReceiveCount 1: a job is tried once. A second delivery would be a second paid model call.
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

# ---------- Results bucket: private, encrypted, TLS only, everything deleted after one day ----------
resource "aws_s3_bucket" "results" {
  bucket        = "${local.name}-ai-results-${local.account_id}"
  force_destroy = true
}

resource "aws_s3_bucket_public_access_block" "results" {
  bucket                  = aws_s3_bucket.results.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "results" {
  bucket = aws_s3_bucket.results.id
  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "results" {
  bucket = aws_s3_bucket.results.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "results" {
  bucket = aws_s3_bucket.results.id
  rule {
    id     = "expire-results"
    status = "Enabled"
    # Only answers expire. The two tiny key state files (status/) stay.
    filter {
      prefix = "results/"
    }
    expiration {
      days = 1
    }
    abort_incomplete_multipart_upload {
      days_after_initiation = 1
    }
  }
}

resource "aws_s3_bucket_policy" "results" {
  bucket = aws_s3_bucket.results.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "DenyInsecureTransport"
        Effect    = "Deny"
        Principal = "*"
        Action    = "s3:*"
        Resource  = [aws_s3_bucket.results.arn, "${aws_s3_bucket.results.arn}/*"]
        Condition = { Bool = { "aws:SecureTransport" = "false" } }
      },
      {
        # The API trusts what it reads here, so only the analyst may write an answer.
        Sid       = "OnlyAnalystMayWriteResults"
        Effect    = "Deny"
        Principal = "*"
        Action    = "s3:PutObject"
        Resource  = "${aws_s3_bucket.results.arn}/results/*"
        Condition = { ArnNotEquals = { "aws:PrincipalArn" = aws_iam_role.analyst.arn } }
      },
      {
        # Key state ("set" or not, never a key) is written only by the AI keys function.
        Sid       = "OnlyKeysFunctionMayWriteKeyState"
        Effect    = "Deny"
        Principal = "*"
        Action    = "s3:PutObject"
        Resource  = "${aws_s3_bucket.results.arn}/status/*"
        Condition = { ArnNotEquals = { "aws:PrincipalArn" = local.ai_keys_role_arn } }
      },
      {
        # Nothing else is ever stored in this bucket.
        Sid         = "NoOtherObjects"
        Effect      = "Deny"
        Principal   = "*"
        Action      = "s3:PutObject"
        NotResource = ["${aws_s3_bucket.results.arn}/results/*", "${aws_s3_bucket.results.arn}/status/*"]
      },
    ]
  })
  depends_on = [aws_s3_bucket_public_access_block.results]
}

# ---------- Analyst role: read the two keys, its queue, its bucket, its logs. Nothing else. ----------
resource "aws_iam_role" "analyst" {
  name        = "${local.name}-ai-analyst"
  description = "bet-ai ${var.stage} AI analyst. Reads the two AI keys, its queue and its bucket. No database, no bookmaker secrets."
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_cloudwatch_log_group" "analyst" {
  name              = "/aws/lambda/${local.name}-ai-analyst"
  retention_in_days = var.log_retention_days
}

resource "aws_iam_role_policy" "analyst" {
  name = "ai-analyst"
  role = aws_iam_role.analyst.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "ReadTheTwoAiKeys"
        Effect   = "Allow"
        Action   = ["secretsmanager:GetSecretValue"]
        Resource = [for p in sort(tolist(local.providers)) : aws_secretsmanager_secret.key[p].arn]
      },
      {
        Sid      = "ReadOwnQueue"
        Effect   = "Allow"
        Action   = ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes"]
        Resource = aws_sqs_queue.this.arn
      },
      {
        # The queue key is shared with the execution queue. Harmless: the analyst may receive only
        # from its own queue, so it can decrypt nothing else.
        Sid      = "DecryptQueueMessages"
        Effect   = "Allow"
        Action   = ["kms:Decrypt"]
        Resource = var.queue_kms_key_arn
      },
      {
        Sid      = "WriteResults"
        Effect   = "Allow"
        Action   = ["s3:PutObject", "s3:GetObject"]
        Resource = "${aws_s3_bucket.results.arn}/results/*"
      },
      {
        # Without ListBucket a missing object answers 403 instead of 404.
        Sid       = "SeeWhichResultsExist"
        Effect    = "Allow"
        Action    = ["s3:ListBucket"]
        Resource  = aws_s3_bucket.results.arn
        Condition = { StringLike = { "s3:prefix" = ["results/*"] } }
      },
      {
        Sid      = "WriteOwnLogs"
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "${aws_cloudwatch_log_group.analyst.arn}:*"
      },
      {
        Sid      = "NeverBookmakerSecretsOrDatabase"
        Effect   = "Deny"
        Action   = ["secretsmanager:*", "rds-db:*"]
        Resource = [local.bookmaker_arn, "arn:aws:rds-db:${var.region}:${local.account_id}:dbuser:*/*"]
      },
    ]
  })
}

data "archive_file" "placeholder" {
  type        = "zip"
  output_path = "${path.module}/.build/placeholder.zip"

  source {
    filename = "index.py"
    content  = <<-PY
      import json


      def handler(event, context):
          records = (event or {}).get("Records", [])
          print(json.dumps({"msg": "AI analyst not installed yet. Jobs are dropped; the app shows a timeout.", "count": len(records)}))
          return {"batchItemFailures": []}
    PY
  }
}

resource "aws_lambda_function" "analyst" {
  function_name = "${local.name}-ai-analyst"
  description   = "bet-ai ${var.stage} AI analyst: writes a plain-words read of one pick. Never bets."
  role          = aws_iam_role.analyst.arn
  runtime       = "python3.13"
  architectures = ["arm64"]
  handler       = local.use_zip ? "betai.ai.handler.handler" : "index.handler"
  memory_size   = var.memory_mb
  timeout       = var.timeout_seconds

  filename         = local.use_zip ? var.zip_path : data.archive_file.placeholder.output_path
  source_code_hash = local.use_zip ? filebase64sha256(var.zip_path) : data.archive_file.placeholder.output_base64sha256

  # No vpc_config on purpose: it must reach the provider over HTTPS without a NAT gateway.

  logging_config {
    log_format = "JSON"
    log_group  = aws_cloudwatch_log_group.analyst.name
  }

  environment {
    variables = {
      STAGE             = var.stage
      AI_SECRET_PREFIX  = local.secret_prefix
      AI_RESULTS_BUCKET = aws_s3_bucket.results.bucket
    }
  }

  depends_on = [aws_iam_role_policy.analyst]
}

resource "aws_lambda_event_source_mapping" "analyst" {
  event_source_arn        = aws_sqs_queue.this.arn
  function_name           = aws_lambda_function.analyst.arn
  batch_size              = 1
  function_response_types = ["ReportBatchItemFailures"]

  scaling_config {
    maximum_concurrency = var.max_concurrency
  }
}
