mock_provider "aws" {
  mock_resource "aws_sns_topic" {
    defaults = { arn = "arn:aws:sns:eu-west-1:123456789012:qa-test-alarms" }
  }
}

variables {
  name         = "qa-test"
  alarm_emails = ["ops@example.com"]
}

run "silence_is_an_alarm" {
  command = apply

  assert {
    condition = alltrue([
      aws_cloudwatch_metric_alarm.this["no-worker"].treat_missing_data == "breaching",
      aws_cloudwatch_metric_alarm.this["no-worker"].metric_name == "Heartbeat",
    ])
    error_message = "When no worker writes anything, that has to raise the alarm."
  }
  assert {
    condition     = alltrue([for alarm in aws_cloudwatch_metric_alarm.this : length(alarm.alarm_actions) == 1])
    error_message = "Every alarm reaches someone."
  }
}

run "logs_dont_pile_up" {
  command = apply

  assert {
    condition     = alltrue([for group in aws_cloudwatch_log_group.service : group.retention_in_days == 30])
    error_message = "Logs are deleted after their time."
  }
  assert {
    condition     = length(aws_cloudwatch_log_group.service) == 3
    error_message = "Each service has its own log group."
  }
}
