output "kms_key_arn" {
  description = "Customer KMS key for the database and the data bucket."
  value       = aws_kms_key.data.arn
}

output "cluster_id" {
  description = "Aurora cluster identifier (CloudWatch dimension DBClusterIdentifier)."
  value       = aws_rds_cluster.this.id
}

output "cluster_resource_id" {
  description = "Cluster resource id, used in rds-db:connect ARNs."
  value       = aws_rds_cluster.this.cluster_resource_id
}

output "endpoint" {
  description = "Writer endpoint host name."
  value       = aws_rds_cluster.this.endpoint
}

output "port" {
  description = "PostgreSQL port."
  value       = aws_rds_cluster.this.port
}

output "database_name" {
  description = "Database name."
  value       = aws_rds_cluster.this.database_name
}

output "max_capacity" {
  description = "Configured maximum ACU."
  value       = var.max_capacity
}

output "master_user_secret_arn" {
  description = "ARN (not the value) of the admin secret managed by RDS. Only operators running migrations read it."
  value       = aws_rds_cluster.this.master_user_secret[0].secret_arn
}

output "security_group_id" {
  description = "Database security group."
  value       = aws_security_group.db.id
}

output "data_bucket_name" {
  description = "S3 data bucket name."
  value       = aws_s3_bucket.data.bucket
}

output "data_bucket_arn" {
  description = "S3 data bucket ARN."
  value       = aws_s3_bucket.data.arn
}

output "deletion_protection" {
  description = "Whether the cluster has deletion protection."
  value       = aws_rds_cluster.this.deletion_protection
}

output "min_capacity" {
  description = "Configured minimum ACU."
  value       = var.min_capacity
}
