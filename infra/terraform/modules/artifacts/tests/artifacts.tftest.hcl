# Plans the module against a mocked provider: no AWS account needed.
mock_provider "aws" {
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{}" }
  }
}

variables {
  name = "qa-artifacts-test"
}

run "private_and_encrypted" {
  command = apply

  assert {
    condition = alltrue([
      aws_s3_bucket_public_access_block.this.block_public_acls,
      aws_s3_bucket_public_access_block.this.block_public_policy,
      aws_s3_bucket_public_access_block.this.ignore_public_acls,
      aws_s3_bucket_public_access_block.this.restrict_public_buckets,
    ])
    error_message = "Nothing in the bucket may become public."
  }
  assert {
    condition     = one(one(aws_s3_bucket_server_side_encryption_configuration.this.rule).apply_server_side_encryption_by_default).sse_algorithm == "AES256"
    error_message = "Files are encrypted at rest without a key of our own."
  }
}

run "only_page_copies_expire" {
  command = apply

  # Screenshots must not: visual baselines live among them.
  assert {
    condition = [
      for rule in aws_s3_bucket_lifecycle_configuration.this.rule : one(rule.filter).prefix
      if length(rule.expiration) > 0
    ] == ["html/"]
    error_message = "Only page copies may expire by age."
  }
}

run "own_key" {
  command = apply
  variables {
    kms_key_arn = "arn:aws:kms:eu-west-1:123456789012:key/00000000-0000-0000-0000-000000000000"
  }
  assert {
    condition     = one(one(aws_s3_bucket_server_side_encryption_configuration.this.rule).apply_server_side_encryption_by_default).sse_algorithm == "aws:kms"
    error_message = "A key of our own is used when there is one."
  }
}

run "expiry_must_leave_audits_alone" {
  command = plan
  variables {
    page_copy_expiry_days = 1
  }
  expect_failures = [var.page_copy_expiry_days]
}
