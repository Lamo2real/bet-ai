output "state_bucket_name" {
  description = "Put this in backend.hcl as bucket."
  value       = aws_s3_bucket.state.bucket
}

output "lock_table_name" {
  description = "Legacy DynamoDB lock table (null when not created)."
  value       = one(aws_dynamodb_table.lock[*].name)
}

output "backend_hcl" {
  description = "Ready-to-copy backend.hcl content."
  value       = <<-EOT
    bucket       = "${aws_s3_bucket.state.bucket}"
    region       = "${var.region}"
    encrypt      = true
    use_lockfile = true
  EOT
}
