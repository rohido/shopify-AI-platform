variable "name" {
  description = "Bucket name, unique across AWS."
  type        = string
}

variable "page_copy_expiry_days" {
  description = "When S3 itself removes page copies. Keep it above the server's PAGE_COPY_RETENTION_DAYS (14)."
  type        = number
  default     = 30

  validation {
    condition     = var.page_copy_expiry_days >= 2
    error_message = "An audit can still be reading its page copies on the day it made them."
  }
}

variable "kms_key_arn" {
  description = "Own encryption key; null for S3's (free, also encrypted at rest)."
  type        = string
  default     = null
}
