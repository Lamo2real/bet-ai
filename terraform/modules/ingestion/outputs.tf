output "worker_function_name" {
  description = "Ingestion worker Lambda name."
  value       = aws_lambda_function.worker.function_name
}

output "worker_role_arn" {
  description = "Ingestion worker role ARN."
  value       = aws_iam_role.worker.arn
}

output "dlq_name" {
  description = "Ingestion dead-letter queue name (CloudWatch dimension QueueName)."
  value       = aws_sqs_queue.dlq.name
}

output "dlq_arn" {
  description = "Ingestion dead-letter queue ARN."
  value       = aws_sqs_queue.dlq.arn
}

output "schedule_names" {
  description = "Names of the (disabled) schedules."
  value       = [for s in aws_scheduler_schedule.this : s.name]
}

output "schedule_states" {
  description = "State of each schedule (DISABLED until Stage 2)."
  value       = { for k, s in aws_scheduler_schedule.this : k => s.state }
}
