mock_provider "aws" {
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012" }
  }
  mock_resource "aws_s3_bucket" {
    defaults = { arn = "arn:aws:s3:::bet-ai-tfstate-123456789012" }
  }
}

run "state_bucket_is_private_versioned_encrypted_and_tls_only" {
  assert {
    condition     = aws_s3_bucket.state.bucket == "bet-ai-tfstate-123456789012"
    error_message = "Default bucket name uses the account id."
  }
  assert {
    condition = alltrue([
      aws_s3_bucket_public_access_block.state.block_public_acls,
      aws_s3_bucket_public_access_block.state.block_public_policy,
      aws_s3_bucket_public_access_block.state.ignore_public_acls,
      aws_s3_bucket_public_access_block.state.restrict_public_buckets,
    ])
    error_message = "The state bucket must block all public access."
  }
  assert {
    condition     = one(aws_s3_bucket_versioning.state.versioning_configuration).status == "Enabled"
    error_message = "State versioning must be on."
  }
  assert {
    condition     = strcontains(aws_s3_bucket_policy.state.policy, "aws:SecureTransport")
    error_message = "The state bucket must deny non-TLS requests."
  }
  assert {
    condition     = one(one(aws_s3_bucket_server_side_encryption_configuration.state.rule).apply_server_side_encryption_by_default).sse_algorithm == "AES256"
    error_message = "State must be encrypted."
  }
}

run "lock_table_is_optional" {
  variables {
    create_lock_table = false
  }
  assert {
    condition     = length(aws_dynamodb_table.lock) == 0
    error_message = "No lock table when disabled."
  }
}

run "lock_table_uses_lockid_key" {
  assert {
    condition     = aws_dynamodb_table.lock[0].hash_key == "LockID" && aws_dynamodb_table.lock[0].billing_mode == "PAY_PER_REQUEST"
    error_message = "The lock table must use LockID and on-demand billing."
  }
}
