output "alarm_topic_arn" {
  description = "SNS topic that receives alarms and budget notifications."
  value       = aws_sns_topic.alarms.arn
}

output "budget_name" {
  description = "Monthly budget name."
  value       = aws_budgets_budget.monthly.name
}

output "alarm_names" {
  description = "All CloudWatch alarm names."
  value = concat(
    [aws_cloudwatch_metric_alarm.api_5xx.alarm_name, aws_cloudwatch_metric_alarm.db_capacity.alarm_name, aws_cloudwatch_metric_alarm.db_cpu.alarm_name],
    [for a in aws_cloudwatch_metric_alarm.lambda_errors : a.alarm_name],
    [for a in aws_cloudwatch_metric_alarm.dlq_depth : a.alarm_name],
  )
}
