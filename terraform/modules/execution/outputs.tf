output "role_arn" {
  description = "Execution role ARN."
  value       = aws_iam_role.this.arn
}

output "function_name" {
  description = "Execution Lambda name."
  value       = aws_lambda_function.this.function_name
}

output "queue_arn" {
  description = "Execution queue ARN."
  value       = aws_sqs_queue.this.arn
}

output "queue_url" {
  description = "Execution queue URL."
  value       = aws_sqs_queue.this.url
}

output "dlq_name" {
  description = "Execution dead-letter queue name (CloudWatch dimension QueueName)."
  value       = aws_sqs_queue.dlq.name
}

output "dlq_arn" {
  description = "Execution dead-letter queue ARN."
  value       = aws_sqs_queue.dlq.arn
}

output "queue_kms_key_arn" {
  description = "KMS key for SQS queues (API sends with it, ingestion DLQ reuses it)."
  value       = aws_kms_key.queues.arn
}

output "bookmaker_kms_key_arn" {
  description = "KMS key for secrets under the bookmaker prefix."
  value       = aws_kms_key.bookmaker.arn
}

output "bookmaker_secret_prefix" {
  description = "Secrets Manager name prefix that only the execution role may read."
  value       = local.bookmaker_prefix
}

output "role_policy_json" {
  description = "Inline policy of the execution role (not secret). Used by tests to prove who may read bookmaker secrets."
  value       = aws_iam_role_policy.this.policy
}

output "reconcile_function_name" {
  description = "Reconciliation job Lambda name."
  value       = aws_lambda_function.reconcile.function_name
}

output "reconcile_schedule_state" {
  description = "ENABLED or DISABLED."
  value       = aws_scheduler_schedule.reconcile.state
}

output "reconcile_log_group_name" {
  description = "Log group of the reconciliation job (the monitoring module reads the stuck bet metric from it)."
  value       = aws_cloudwatch_log_group.reconcile.name
}
