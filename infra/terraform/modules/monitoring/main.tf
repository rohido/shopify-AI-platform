# Logs of the platform and the few alarms worth waking someone for. Everything is read from the
# JSON lines the services write to stdout anyway: no agent, no metrics library, no extra service.
# The messages looked for are constants of the server (modules/operations/log-messages.ts); a test
# there fails when the two drift apart.

terraform {
  required_version = ">= 1.17"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.75"
    }
  }
}

locals {
  # One metric each; CloudWatch bills them by the month they report in.
  metrics = {
    Heartbeat = {
      service = "worker", pattern = "{ $.msg = \"Queue metrics\" }", value = "1"
    }
    OldestWaitSeconds = {
      service = "worker", pattern = "{ $.msg = \"Queue metrics\" }", value = "$.metrics.oldestWaitSeconds"
    }
    JobsFailed = {
      service = "worker", pattern = "{ $.msg = \"Job failed for good\" }", value = "1"
    }
    ApiErrors = {
      service = "api", pattern = "{ $.res.statusCode >= 500 }", value = "1"
    }
  }

  alarms = {
    no-worker = {
      metric      = "Heartbeat"
      statistic   = "Sum"
      comparison  = "LessThanThreshold"
      threshold   = 1
      periods     = 1
      missing     = "breaching"
      description = "No worker has reported for five minutes: audits, emails and the nightly clean-up stand still."
    }
    jobs-stuck = {
      metric      = "OldestWaitSeconds"
      statistic   = "Maximum"
      comparison  = "GreaterThanThreshold"
      threshold   = var.max_wait_seconds
      periods     = 3
      missing     = "ignore"
      description = "A job has waited too long: too few workers, or none for its queue (see the Operations page)."
    }
    jobs-failing = {
      metric      = "JobsFailed"
      statistic   = "Sum"
      comparison  = "GreaterThanThreshold"
      threshold   = var.max_failed_jobs
      periods     = 1
      missing     = "notBreaching"
      description = "Many jobs failed for good within five minutes. The operators' email lists them."
    }
    api-errors = {
      metric      = "ApiErrors"
      statistic   = "Sum"
      comparison  = "GreaterThanThreshold"
      threshold   = var.max_api_errors
      periods     = 1
      missing     = "notBreaching"
      description = "The API answered many requests with a server error within five minutes."
    }
  }
}

resource "aws_cloudwatch_log_group" "service" {
  for_each          = toset(["api", "worker", "web"])
  name              = "/${var.name}/${each.key}"
  retention_in_days = var.log_retention_days
}

resource "aws_cloudwatch_log_metric_filter" "this" {
  for_each       = local.metrics
  name           = each.key
  log_group_name = aws_cloudwatch_log_group.service[each.value.service].name
  pattern        = each.value.pattern

  metric_transformation {
    namespace = var.name
    name      = each.key
    value     = each.value.value
  }
}

resource "aws_sns_topic" "alarms" {
  name = "${var.name}-alarms"
}

# Each address confirms once, through the email AWS sends it.
resource "aws_sns_topic_subscription" "email" {
  for_each  = toset(var.alarm_emails)
  topic_arn = aws_sns_topic.alarms.arn
  protocol  = "email"
  endpoint  = each.value
}

resource "aws_cloudwatch_metric_alarm" "this" {
  for_each            = local.alarms
  alarm_name          = "${var.name}-${each.key}"
  alarm_description   = each.value.description
  namespace           = var.name
  metric_name         = each.value.metric
  statistic           = each.value.statistic
  comparison_operator = each.value.comparison
  threshold           = each.value.threshold
  period              = 300
  evaluation_periods  = each.value.periods
  treat_missing_data  = each.value.missing
  alarm_actions       = [aws_sns_topic.alarms.arn]
  ok_actions          = [aws_sns_topic.alarms.arn]
  depends_on          = [aws_cloudwatch_log_metric_filter.this]
}
