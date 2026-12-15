output "bucket" {
  description = "S3_BUCKET of the server."
  value       = aws_s3_bucket.this.bucket
}

output "arn" {
  value = aws_s3_bucket.this.arn
}

output "access_policy" {
  description = "IAM policy (JSON) for the role the server runs as."
  value       = data.aws_iam_policy_document.access.json
}
