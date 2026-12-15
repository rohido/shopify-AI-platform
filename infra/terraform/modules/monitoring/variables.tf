variable "name" {
  description = "Name of the deployment, e.g. qa-production: log groups, metrics and alarms carry it."
  type        = string
}

variable "alarm_emails" {
  description = "Who is told when an alarm goes off and when it is over."
  type        = list(string)
}

variable "log_retention_days" {
  description = "How long logs are kept."
  type        = number
  default     = 30
}

variable "max_wait_seconds" {
  description = "How long a job may wait before someone looks: audits of one store wait for each other."
  type        = number
  default     = 1800
}

variable "max_failed_jobs" {
  description = "Jobs that may fail for good within five minutes; operators get an email about any."
  type        = number
  default     = 10
}

variable "max_api_errors" {
  description = "Requests the API may answer with a server error within five minutes."
  type        = number
  default     = 5
}
