# The private bucket the server keeps its files in (ARTIFACTS_DRIVER=s3): page copies,
# screenshots, recordings, design renders and PDF reports. Only the application reads it; browsers
# get files through the API, which checks who asks.

terraform {
  required_version = ">= 1.17"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.75"
    }
  }
}

resource "aws_s3_bucket" "this" {
  bucket = var.name
  # Deleting the stack must not take the evidence with it: empty the bucket by hand first.
  force_destroy = false
}

resource "aws_s3_bucket_public_access_block" "this" {
  bucket                  = aws_s3_bucket.this.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "this" {
  bucket = aws_s3_bucket.this.id
  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "this" {
  bucket = aws_s3_bucket.this.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm     = var.kms_key_arn == null ? "AES256" : "aws:kms"
      kms_master_key_id = var.kms_key_arn
    }
    # One data key per bucket instead of per object: KMS requests cost money.
    bucket_key_enabled = var.kms_key_arn != null
  }
}

# The application deletes files itself, because only it knows which are still needed (a visual
# baseline can be years old). These rules catch what it can't see: files of an audit that died
# before its rows were written, and uploads that were never finished.
#
# No move to a cheaper storage class: files average 35 KB, and Standard-IA bills at least 128 KB.
resource "aws_s3_bucket_lifecycle_configuration" "this" {
  bucket = aws_s3_bucket.this.id

  rule {
    id     = "page-copies"
    status = "Enabled"
    filter {
      prefix = "html/"
    }
    expiration {
      days = var.page_copy_expiry_days
    }
  }

  rule {
    id     = "unfinished-uploads"
    status = "Enabled"
    filter {}
    abort_incomplete_multipart_upload {
      days_after_initiation = 1
    }
  }
}

data "aws_iam_policy_document" "tls_only" {
  statement {
    sid       = "TlsOnly"
    effect    = "Deny"
    actions   = ["s3:*"]
    resources = [aws_s3_bucket.this.arn, "${aws_s3_bucket.this.arn}/*"]
    principals {
      type        = "*"
      identifiers = ["*"]
    }
    condition {
      test     = "Bool"
      variable = "aws:SecureTransport"
      values   = ["false"]
    }
  }
}

resource "aws_s3_bucket_policy" "this" {
  bucket = aws_s3_bucket.this.id
  policy = data.aws_iam_policy_document.tls_only.json
  # S3 refuses policies while it is still applying the access block.
  depends_on = [aws_s3_bucket_public_access_block.this]
}

# What the application's role may do with it: nothing with the bucket itself.
data "aws_iam_policy_document" "access" {
  statement {
    sid       = "Files"
    actions   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
    resources = ["${aws_s3_bucket.this.arn}/*"]
  }
  # Without it, a file that doesn't exist reads as "access denied" instead of "not found".
  statement {
    sid       = "List"
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.this.arn]
  }
}
