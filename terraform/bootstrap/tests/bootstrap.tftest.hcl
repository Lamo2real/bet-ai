mock_provider "aws" {
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012" }
  }
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}" }
  }
  mock_data "aws_iam_openid_connect_provider" {
    defaults = { arn = "arn:aws:iam::123456789012:oidc-provider/token.actions.githubusercontent.com" }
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

run "github_roles_are_off_unless_a_subject_is_given" {
  assert {
    condition     = length(aws_iam_role.plan) == 0 && length(aws_iam_role.apply) == 0
    error_message = "No GitHub roles without github_subject_prefix."
  }
}

run "github_roles_trust_only_the_given_repository_and_environment" {
  variables {
    github_subject_prefix = "repo:OWNER@1/bet-ai@2"
    apply_stages          = ["dev", "prod"]
  }
  assert {
    condition     = contains(flatten([for c in data.aws_iam_policy_document.apply_trust["prod"].statement[0].condition : c.values]), "repo:OWNER@1/bet-ai@2:environment:prod")
    error_message = "Prod trusts its Environment."
  }
  assert {
    condition     = !contains(flatten([for c in data.aws_iam_policy_document.apply_trust["prod"].statement[0].condition : c.values]), "repo:OWNER@1/bet-ai@2:ref:refs/heads/main")
    error_message = "Prod must not trust a branch run."
  }
  assert {
    condition     = contains(flatten([for c in data.aws_iam_policy_document.apply_trust["dev"].statement[0].condition : c.values]), "repo:OWNER@1/bet-ai@2:environment:dev")
    error_message = "Dev trusts its Environment."
  }
  assert {
    condition     = !contains(flatten([for c in data.aws_iam_policy_document.apply_trust["dev"].statement[0].condition : c.values]), "repo:OWNER@1/bet-ai@2:ref:refs/heads/main")
    error_message = "Dev must not trust a branch run: only the dev Environment (the apply job sets environment: dev)."
  }
  assert {
    condition     = contains(flatten([for c in data.aws_iam_policy_document.plan_trust[0].statement[0].condition : c.values]), "repo:OWNER@1/bet-ai@2:ref:refs/heads/main")
    error_message = "The plan role still trusts plan jobs on main (they have no Environment)."
  }
  assert {
    condition     = !contains(flatten([for st in data.aws_iam_policy_document.plan[0].statement : st.actions]), "secretsmanager:GetSecretValue")
    error_message = "The plan role never reads secret values."
  }
}

run "apply_roles_are_fenced_to_their_own_stage" {
  variables {
    github_subject_prefix = "repo:OWNER@1/bet-ai@2"
    apply_stages          = ["dev", "prod"]
  }
  assert {
    condition = alltrue([
      for arn in one([for st in data.aws_iam_policy_document.apply["dev"].statement : st.resources if st.sid == "NamedResources"]) :
      strcontains(arn, "bet-ai-dev") || strcontains(arn, "bet-ai/dev/") || strcontains(arn, "event-source-mapping")
    ])
    error_message = "Dev NamedResources may only name dev resources (bet-ai-dev-*, bet-ai/dev/*)."
  }
  assert {
    condition     = contains(one([for st in data.aws_iam_policy_document.apply["dev"].statement : st.resources if st.sid == "NamedResources"]), "arn:aws:secretsmanager:eu-north-1:123456789012:secret:bet-ai/dev/*")
    error_message = "Dev secrets are limited to bet-ai/dev/*."
  }
  assert {
    condition     = !anytrue([for arn in one([for st in data.aws_iam_policy_document.apply["dev"].statement : st.resources if st.sid == "NamedResources"]) : strcontains(arn, "prod")])
    error_message = "The dev role must not name prod resources."
  }
  assert {
    condition = alltrue([
      for sid in ["DenyNamedWritesOutsideStage", "DenyDestructiveUntaggedProject", "DenyDestructiveOtherStage"] :
      contains([for st in data.aws_iam_policy_document.apply["dev"].statement : st.sid if st.effect == "Deny"], sid)
    ])
    error_message = "The broad region grant is fenced by the stage and tag Deny statements."
  }
  assert {
    condition     = contains(one([for st in data.aws_iam_policy_document.apply["dev"].statement : st.not_resources if st.sid == "DenyNamedWritesOutsideStage"]), "arn:aws:lambda:eu-north-1:123456789012:function:bet-ai-dev-*")
    error_message = "lambda:InvokeFunction (the pipeline's migrate step) stays allowed on bet-ai-dev-* functions."
  }
  assert {
    condition     = contains(one([for st in data.aws_iam_policy_document.apply["dev"].statement : st.actions if st.sid == "NamedResources"]), "lambda:*")
    error_message = "The dev apply role may invoke its own functions (deploy.yml migrate and seed steps)."
  }
}
