output "log_groups" {
  description = "Log group name by service (api, worker, web)."
  value       = { for service, group in aws_cloudwatch_log_group.service : service => group.name }
}

output "log_group_arns" {
  value = { for service, group in aws_cloudwatch_log_group.service : service => group.arn }
}

output "alarm_topic_arn" {
  description = "For alarms of other modules (database, load balancer)."
  value       = aws_sns_topic.alarms.arn
}
