locals {
  name = "bet-ai-${var.stage}"
}

data "aws_caller_identity" "current" {}

# ---------- Customer KMS key: database, its master secret and the data bucket ----------
resource "aws_kms_key" "data" {
  description             = "bet-ai ${var.stage}: encrypts the database, its secret and the data bucket"
  enable_key_rotation     = true
  deletion_window_in_days = var.protect_data ? 30 : 7
}

resource "aws_kms_alias" "data" {
  name          = "alias/${local.name}-data"
  target_key_id = aws_kms_key.data.key_id
}

# ---------- Network access: only the Lambda security groups ----------
resource "aws_security_group" "db" {
  name        = "${local.name}-db"
  description = "PostgreSQL: only reachable from the API, execution and worker Lambdas"
  vpc_id      = var.vpc_id

  tags = { Name = "${local.name}-db" }
}

resource "aws_vpc_security_group_ingress_rule" "db_from_lambda" {
  for_each = var.client_security_group_ids

  security_group_id            = aws_security_group.db.id
  description                  = "PostgreSQL from the ${each.key} Lambda security group"
  referenced_security_group_id = each.value
  from_port                    = 5432
  to_port                      = 5432
  ip_protocol                  = "tcp"
}

resource "aws_db_subnet_group" "this" {
  name        = local.name
  description = "bet-ai ${var.stage} isolated subnets"
  subnet_ids  = var.subnet_ids
}

# TLS required for every connection.
resource "aws_rds_cluster_parameter_group" "this" {
  name        = local.name
  family      = var.parameter_group_family
  description = "bet-ai ${var.stage}: TLS required for every connection"

  parameter {
    name         = "rds.force_ssl"
    value        = "1"
    apply_method = "immediate"
  }
}

resource "aws_cloudwatch_log_group" "postgresql" {
  name              = "/aws/rds/cluster/${local.name}/postgresql"
  retention_in_days = var.log_retention_days
}

# ---------- Aurora Serverless v2 PostgreSQL ----------
resource "aws_rds_cluster" "this" {
  cluster_identifier = local.name
  engine             = "aurora-postgresql"
  engine_mode        = "provisioned"
  engine_version     = var.engine_version
  database_name      = var.database_name

  # The admin password is generated and kept in Secrets Manager (encrypted with the data key).
  # It is never in Terraform configuration or outputs.
  master_username               = var.master_username
  manage_master_user_password   = true
  master_user_secret_kms_key_id = aws_kms_key.data.arn

  # IAM database authentication: the Lambdas sign a short-lived token, no password on the hot path.
  iam_database_authentication_enabled = true

  storage_encrypted = true
  kms_key_id        = aws_kms_key.data.arn

  db_subnet_group_name            = aws_db_subnet_group.this.name
  vpc_security_group_ids          = [aws_security_group.db.id]
  db_cluster_parameter_group_name = aws_rds_cluster_parameter_group.this.name

  backup_retention_period = var.backup_retention_days
  preferred_backup_window = "02:00-03:00"
  copy_tags_to_snapshot   = true
  deletion_protection     = var.deletion_protection
  # A final snapshot and the automated backups survive a delete or a forced replacement, also in dev
  # (final_snapshot and keep_automated_backups default to true). They cost almost nothing at dev size.
  skip_final_snapshot             = !(var.protect_data || var.final_snapshot)
  final_snapshot_identifier       = var.protect_data || var.final_snapshot ? "${local.name}-final" : null
  delete_automated_backups        = !(var.protect_data || var.keep_automated_backups)
  apply_immediately               = !var.protect_data
  enabled_cloudwatch_logs_exports = ["postgresql"]

  serverlessv2_scaling_configuration {
    min_capacity             = var.min_capacity
    max_capacity             = var.max_capacity
    seconds_until_auto_pause = var.min_capacity == 0 ? var.seconds_until_auto_pause : null
  }

  depends_on = [aws_cloudwatch_log_group.postgresql]

  # auto_minor_version_upgrade is on, so AWS raises the minor version in a maintenance window. Without
  # this, the next plan would try to set engine_version back to the old pin (a downgrade, which fails).
  # For a major upgrade, raise var.engine_version and parameter_group_family and remove this ignore
  # for that one apply (docs/AWS_ARCHITECTURE.md).
  lifecycle {
    ignore_changes = [engine_version]
  }
}

resource "aws_rds_cluster_instance" "this" {
  count = var.instance_count

  identifier                 = "${local.name}-${count.index + 1}"
  cluster_identifier         = aws_rds_cluster.this.id
  instance_class             = "db.serverless"
  engine                     = aws_rds_cluster.this.engine
  engine_version             = aws_rds_cluster.this.engine_version
  publicly_accessible        = false
  db_subnet_group_name       = aws_db_subnet_group.this.name
  auto_minor_version_upgrade = true
  copy_tags_to_snapshot      = true
  apply_immediately          = !var.protect_data

  # Follows the cluster after an automatic minor upgrade (see aws_rds_cluster.this).
  lifecycle {
    ignore_changes = [engine_version]
  }
}

# ---------- S3 data bucket (raw feeds, reports) ----------
resource "aws_s3_bucket" "data" {
  bucket        = "${local.name}-data-${data.aws_caller_identity.current.account_id}"
  force_destroy = !var.protect_data
}

resource "aws_s3_bucket_public_access_block" "data" {
  bucket = aws_s3_bucket.data.id

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "data" {
  bucket = aws_s3_bucket.data.id

  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "data" {
  bucket = aws_s3_bucket.data.id

  rule {
    bucket_key_enabled = true

    apply_server_side_encryption_by_default {
      sse_algorithm     = "aws:kms"
      kms_master_key_id = aws_kms_key.data.arn
    }
  }
}

resource "aws_s3_bucket_versioning" "data" {
  bucket = aws_s3_bucket.data.id

  versioning_configuration {
    status = var.protect_data ? "Enabled" : "Suspended"
  }
}

resource "aws_s3_bucket_policy" "data" {
  bucket = aws_s3_bucket.data.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "DenyInsecureTransport"
      Effect    = "Deny"
      Principal = "*"
      Action    = "s3:*"
      Resource  = [aws_s3_bucket.data.arn, "${aws_s3_bucket.data.arn}/*"]
      Condition = { Bool = { "aws:SecureTransport" = "false" } }
    }]
  })

  depends_on = [aws_s3_bucket_public_access_block.data]
}

resource "aws_s3_bucket_lifecycle_configuration" "data" {
  bucket = aws_s3_bucket.data.id

  rule {
    id     = "abort-incomplete-uploads"
    status = "Enabled"

    filter {}

    abort_incomplete_multipart_upload {
      days_after_initiation = 7
    }
  }

  rule {
    id     = "raw-data-tiering"
    status = "Enabled"

    filter {
      prefix = "raw/"
    }

    transition {
      days          = 30
      storage_class = "STANDARD_IA"
    }

    transition {
      days          = 90
      storage_class = "GLACIER_IR"
    }
  }

  rule {
    id     = "reports-tiering"
    status = "Enabled"

    filter {
      prefix = "reports/"
    }

    transition {
      days          = 60
      storage_class = "STANDARD_IA"
    }
  }

  dynamic "rule" {
    for_each = var.protect_data ? [1] : []

    content {
      id     = "expire-old-versions"
      status = "Enabled"

      filter {}

      noncurrent_version_expiration {
        noncurrent_days = 30
      }
    }
  }

  depends_on = [aws_s3_bucket_versioning.data]
}
