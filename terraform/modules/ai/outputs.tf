output "queue_arn" {
  value = aws_sqs_queue.this.arn
}

output "queue_url" {
  value = aws_sqs_queue.this.url
}

output "dlq_name" {
  value = aws_sqs_queue.dlq.name
}

output "results_bucket_name" {
  value = aws_s3_bucket.results.bucket
}

output "results_bucket_arn" {
  value = aws_s3_bucket.results.arn
}

output "secret_prefix" {
  value = local.secret_prefix
}

output "secret_arns" {
  description = "The two AI key secrets (anthropic, openai). ARNs only, never a value."
  value       = [for p in sort(tolist(local.providers)) : aws_secretsmanager_secret.key[p].arn]
}

output "analyst_function_name" {
  value = aws_lambda_function.analyst.function_name
}
