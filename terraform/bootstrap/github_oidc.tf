# GitHub Actions OIDC roles for the deploy pipeline (.github/workflows/deploy.yml).
#
# Off by default (github_subject_prefix = ""), so the offline checks and the state bucket still work alone.
# The account may already have the GitHub OIDC provider (one per URL is allowed), so it is looked up and only
# created when create_oidc_provider is true.
#
# Roles created here:
#   bet-ai-github-plan          read only, every plan job (pull requests and main)
#   bet-ai-github-apply-<stage> write, one per stage in var.apply_stages, trusts only that GitHub Environment
#
# Names, buckets, queues, secrets and logs of the app all start with "bet-ai-<stage>-" or "bet-ai/<stage>/", and each
# apply role is fenced to its own stage's names. A few services cannot be limited by name (EC2, RDS, Cognito, API
# Gateway, CloudFront, WAF): they are limited to the region, and their destructive calls are denied unless the
# resource is tagged project = bet-ai and stage = <stage>. See docs/CICD.md for what is still broad.

variable "github_subject_prefix" {
  description = "OIDC subject prefix of this repository, for example repo:OWNER@OWNER_ID/REPO@REPO_ID (immutable subject claims) or repo:OWNER/REPO. Empty disables the roles. Read it with: gh api repos/OWNER/REPO/actions/oidc/customization/sub"
  type        = string
  default     = ""
}

variable "create_oidc_provider" {
  description = "Create the GitHub OIDC identity provider. Leave false when the account already has token.actions.githubusercontent.com (only one is allowed)."
  type        = bool
  default     = false
}

variable "apply_stages" {
  description = "Stages that get an apply role. Each role trusts only its own GitHub Environment."
  type        = list(string)
  default     = ["dev"]

  validation {
    condition     = alltrue([for s in var.apply_stages : contains(["dev", "test", "prod"], s)])
    error_message = "Stages are dev, test or prod."
  }
}

variable "app_region" {
  description = "Region where the app is deployed. The apply roles may only act here (and in us-east-1 for CloudFront and WAF)."
  type        = string
  default     = "eu-north-1"
}

locals {
  github_enabled = var.github_subject_prefix != ""
  account_id     = data.aws_caller_identity.current.account_id
  oidc_url       = "token.actions.githubusercontent.com"
  oidc_arn       = local.github_enabled ? (var.create_oidc_provider ? aws_iam_openid_connect_provider.github[0].arn : data.aws_iam_openid_connect_provider.github[0].arn) : ""
  state_bucket   = aws_s3_bucket.state.arn
  apply_stages   = local.github_enabled ? toset(var.apply_stages) : toset([])

  # ARNs of one stage's named resources. Every name in terraform/modules starts with bet-ai-<stage>- or
  # bet-ai/<stage>/ (the VPC flow log group is /bet-ai/<stage>/..., the reconcile schedule is in the default group).
  stage_named_arns = { for st in var.apply_stages : st => [
    "arn:aws:lambda:${var.app_region}:${local.account_id}:function:bet-ai-${st}-*",
    "arn:aws:lambda:${var.app_region}:${local.account_id}:event-source-mapping:*",
    "arn:aws:sqs:${var.app_region}:${local.account_id}:bet-ai-${st}-*",
    "arn:aws:sns:${var.app_region}:${local.account_id}:bet-ai-${st}-*",
    "arn:aws:scheduler:${var.app_region}:${local.account_id}:schedule/bet-ai-${st}-*/*",
    "arn:aws:scheduler:${var.app_region}:${local.account_id}:schedule/default/bet-ai-${st}-*",
    "arn:aws:scheduler:${var.app_region}:${local.account_id}:schedule-group/bet-ai-${st}-*",
    "arn:aws:dynamodb:${var.app_region}:${local.account_id}:table/bet-ai-${st}-*",
    "arn:aws:s3:::bet-ai-${st}-*",
    "arn:aws:s3:::bet-ai-${st}-*/*",
    "arn:aws:logs:${var.app_region}:${local.account_id}:log-group:/aws/*/bet-ai-${st}-*",
    "arn:aws:logs:${var.app_region}:${local.account_id}:log-group:/aws/*/bet-ai-${st}-*:*",
    "arn:aws:logs:${var.app_region}:${local.account_id}:log-group:/aws/rds/cluster/bet-ai-${st}/*",
    "arn:aws:logs:${var.app_region}:${local.account_id}:log-group:/bet-ai/${st}/*",
    "arn:aws:logs:${var.app_region}:${local.account_id}:log-group:bet-ai-${st}-*",
    "arn:aws:logs:${var.app_region}:${local.account_id}:log-group:bet-ai-${st}-*:*",
    "arn:aws:logs:us-east-1:${local.account_id}:log-group:aws-waf-logs-bet-ai-${st}-*",
    "arn:aws:logs:us-east-1:${local.account_id}:log-group:aws-waf-logs-bet-ai-${st}-*:*",
    "arn:aws:cloudwatch:${var.app_region}:${local.account_id}:alarm:bet-ai-${st}-*",
    "arn:aws:secretsmanager:${var.app_region}:${local.account_id}:secret:bet-ai/${st}/*",
    "arn:aws:kms:${var.app_region}:${local.account_id}:alias/bet-ai-${st}-*",
  ] }

  # Single-resource writes on the named services (see DenyNamedWritesOutsideStage).
  named_write_actions = [
    "lambda:DeleteFunction", "lambda:UpdateFunctionCode", "lambda:UpdateFunctionConfiguration", "lambda:PublishVersion",
    "lambda:AddPermission", "lambda:RemovePermission", "lambda:InvokeFunction", "lambda:PutFunctionConcurrency",
    "lambda:DeleteFunctionConcurrency",
    "sqs:DeleteQueue", "sqs:SetQueueAttributes", "sqs:PurgeQueue", "sqs:SendMessage", "sqs:DeleteMessage",
    "sns:DeleteTopic", "sns:SetTopicAttributes", "sns:Subscribe", "sns:Publish",
    "scheduler:DeleteSchedule", "scheduler:UpdateSchedule", "scheduler:DeleteScheduleGroup",
    "dynamodb:DeleteTable", "dynamodb:UpdateTable",
    "logs:DeleteLogGroup", "logs:PutRetentionPolicy", "logs:DeleteMetricFilter",
    "cloudwatch:DeleteAlarms", "cloudwatch:PutMetricAlarm",
    "secretsmanager:DeleteSecret", "secretsmanager:PutSecretValue", "secretsmanager:UpdateSecret",
    "secretsmanager:PutResourcePolicy", "secretsmanager:DeleteResourcePolicy",
  ]

  # Delete, stop and disable calls that support aws:ResourceTag (see DenyDestructive*). Modify and update calls
  # are left out on purpose: a normal apply makes them, and a tag check there could break a deploy. They stay
  # region scoped (docs/CICD.md lists them).
  tagged_destructive_actions = [
    "rds:DeleteDBCluster", "rds:DeleteDBInstance", "rds:StopDBCluster", "rds:DeleteDBSubnetGroup",
    "rds:DeleteDBClusterParameterGroup",
    "cognito-idp:DeleteUserPool", "cognito-idp:DeleteUserPoolClient",
    "kms:ScheduleKeyDeletion", "kms:DisableKey",
    "ec2:DeleteVpc", "ec2:DeleteSubnet", "ec2:DeleteSecurityGroup", "ec2:DeleteRouteTable",
    "ec2:DeleteVpcEndpoints", "ec2:DeleteInternetGateway", "ec2:DeleteNatGateway", "ec2:TerminateInstances",
  ]
}

resource "aws_iam_openid_connect_provider" "github" {
  count = local.github_enabled && var.create_oidc_provider ? 1 : 0

  url            = "https://${local.oidc_url}"
  client_id_list = ["sts.amazonaws.com"]
}

data "aws_iam_openid_connect_provider" "github" {
  count = local.github_enabled && !var.create_oidc_provider ? 1 : 0

  url = "https://${local.oidc_url}"
}

# ---------------------------------------------------------------------------
# Plan role: read only. Pull requests and runs on main.
# ---------------------------------------------------------------------------

data "aws_iam_policy_document" "plan_trust" {
  count = local.github_enabled ? 1 : 0

  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]
    principals {
      type        = "Federated"
      identifiers = [local.oidc_arn]
    }
    condition {
      test     = "StringEquals"
      variable = "${local.oidc_url}:aud"
      values   = ["sts.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "${local.oidc_url}:sub"
      values   = ["${var.github_subject_prefix}:pull_request", "${var.github_subject_prefix}:ref:refs/heads/main"]
    }
  }
}

data "aws_iam_policy_document" "plan" {
  count = local.github_enabled ? 1 : 0

  # Describe, get and list for the services the stacks use. No secret values, no object reads outside the state.
  statement {
    sid = "ReadInfrastructure"
    actions = [
      "ec2:Describe*",
      "rds:Describe*", "rds:ListTagsForResource",
      "cognito-idp:Describe*", "cognito-idp:Get*", "cognito-idp:List*",
      # Terraform reads the admin user and its group while planning.
      "cognito-idp:AdminGetUser", "cognito-idp:AdminListGroupsForUser",
      "apigateway:GET",
      "lambda:Get*", "lambda:List*",
      "sqs:Get*", "sqs:List*",
      "scheduler:Get*", "scheduler:List*",
      "secretsmanager:Describe*", "secretsmanager:GetResourcePolicy", "secretsmanager:List*",
      "kms:Describe*", "kms:Get*", "kms:List*",
      "cloudfront:Get*", "cloudfront:List*",
      "logs:Describe*", "logs:List*",
      "cloudwatch:Describe*", "cloudwatch:List*", "cloudwatch:Get*",
      "budgets:View*", "budgets:Describe*", "budgets:ListTagsForResource",
      "sns:Get*", "sns:List*", "logs:ListTagsForResource", "lambda:ListTags", "kms:ListResourceTags",
      "wafv2:Get*", "wafv2:List*", "wafv2:Describe*",
      "dynamodb:Describe*", "dynamodb:List*",
      "iam:Get*", "iam:List*",
      "tag:Get*",
    ]
    resources = ["*"]
  }

  statement {
    sid       = "ReadAppBucketSettings"
    actions   = ["s3:GetBucket*", "s3:GetEncryptionConfiguration", "s3:GetLifecycleConfiguration", "s3:GetAccelerateConfiguration", "s3:GetReplicationConfiguration", "s3:ListBucket"]
    resources = ["arn:aws:s3:::bet-ai-*"]
  }

  # Objects Terraform manages in the app buckets (the web app's config.json) and the state itself.
  statement {
    sid       = "ReadAppObjects"
    actions   = ["s3:GetObject", "s3:GetObjectTagging", "s3:GetObjectVersion"]
    resources = ["arn:aws:s3:::bet-ai-*/*"]
  }

  # S3 native locking writes and deletes only the .tflock object. Plan cannot write terraform.tfstate.
  statement {
    sid       = "LockState"
    actions   = ["s3:PutObject", "s3:DeleteObject"]
    resources = ["${local.state_bucket}/*.tflock"]
  }
}

resource "aws_iam_role" "plan" {
  count = local.github_enabled ? 1 : 0

  name                 = "bet-ai-github-plan"
  description          = "bet-ai GitHub Actions: read only terraform plan"
  assume_role_policy   = data.aws_iam_policy_document.plan_trust[0].json
  max_session_duration = 3600
}

resource "aws_iam_role_policy" "plan" {
  count = local.github_enabled ? 1 : 0

  name   = "plan-read-only"
  role   = aws_iam_role.plan[0].id
  policy = data.aws_iam_policy_document.plan[0].json
}

# ---------------------------------------------------------------------------
# Apply roles: one per stage.
# ---------------------------------------------------------------------------

data "aws_iam_policy_document" "apply_trust" {
  for_each = local.apply_stages

  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]
    principals {
      type        = "Federated"
      identifiers = [local.oidc_arn]
    }
    condition {
      test     = "StringEquals"
      variable = "${local.oidc_url}:aud"
      values   = ["sts.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "${local.oidc_url}:sub"
      # Only the stage's own GitHub Environment. A job on main without `environment:` cannot assume it.
      values = ["${var.github_subject_prefix}:environment:${each.key}"]
    }
  }
}

data "aws_iam_policy_document" "apply" {
  for_each = local.apply_stages

  statement {
    sid       = "State"
    actions   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
    resources = ["${local.state_bucket}/*/${each.key}/*"]
  }
  statement {
    sid       = "StateList"
    actions   = ["s3:ListBucket", "s3:GetBucketLocation"]
    resources = [local.state_bucket]
  }

  # Services whose resources can be named: limited to this stage's names (bet-ai-<stage>-*, bet-ai/<stage>/*).
  statement {
    sid       = "NamedResources"
    actions   = ["lambda:*", "sqs:*", "sns:*", "scheduler:*", "dynamodb:*", "s3:*", "logs:*", "cloudwatch:*", "secretsmanager:*", "kms:*Alias*"]
    resources = local.stage_named_arns[each.key]
  }

  # Calls that have no resource to name (creating things, listing) and the services that cannot be named by
  # resource. All are limited to the region (CloudFront and WAF live in us-east-1). The two Deny statements
  # below fence what this broad grant can change: writes on named services only reach this stage's names, and
  # destructive calls on EC2, RDS, Cognito and KMS only reach resources tagged project = bet-ai and stage = <stage>.
  statement {
    sid = "RegionScoped"
    actions = [
      "ec2:*", "rds:*", "cognito-idp:*", "apigateway:*", "kms:*", "lambda:*", "sqs:*", "sns:*", "scheduler:*",
      "logs:*", "cloudwatch:*", "secretsmanager:*", "dynamodb:*", "application-autoscaling:*",
      "cloudfront:*", "wafv2:*",
    ]
    resources = ["*"]
    condition {
      test     = "StringEquals"
      variable = "aws:RequestedRegion"
      values   = [var.app_region, "us-east-1"]
    }
  }

  # Writes that always name one resource: deny them on anything that is not this stage's own. The actions are
  # listed one by one (no wildcards), so List, Describe and create calls that use Resource "*" are not affected.
  # S3 is not here: it is not in RegionScoped, and the State statement must keep writing the state bucket.
  statement {
    sid           = "DenyNamedWritesOutsideStage"
    effect        = "Deny"
    actions       = local.named_write_actions
    not_resources = local.stage_named_arns[each.key]
  }

  # Destructive calls on services whose resources have no bet-ai name. Each listed action supports the
  # aws:ResourceTag condition key. A resource without the tags (another app's) is denied too. Creates are not
  # listed, so nothing new is blocked. The provider's default_tags put project and stage on every resource.
  statement {
    sid       = "DenyDestructiveUntaggedProject"
    effect    = "Deny"
    actions   = local.tagged_destructive_actions
    resources = ["*"]
    condition {
      test     = "StringNotEquals"
      variable = "aws:ResourceTag/project"
      values   = ["bet-ai"]
    }
  }
  statement {
    sid       = "DenyDestructiveOtherStage"
    effect    = "Deny"
    actions   = local.tagged_destructive_actions
    resources = ["*"]
    condition {
      test     = "StringNotEquals"
      variable = "aws:ResourceTag/stage"
      values   = [each.key]
    }
  }

  statement {
    sid       = "Budgets"
    actions   = ["budgets:*"]
    resources = ["arn:aws:budgets::${local.account_id}:budget/bet-ai-*"]
  }
  statement {
    sid       = "BudgetsList"
    actions   = ["budgets:ViewBudget", "budgets:DescribeBudget*"]
    resources = ["*"]
  }

  statement {
    sid       = "ServiceLinkedRoles"
    actions   = ["iam:CreateServiceLinkedRole", "iam:GetRole", "iam:ListRoles"]
    resources = ["*"]
  }

  # Roles and policies of the app only. Policies attached to roles are limited to the app's own and the AWS Lambda ones.
  statement {
    sid = "AppRoles"
    actions = [
      "iam:CreateRole", "iam:DeleteRole", "iam:UpdateRole", "iam:UpdateAssumeRolePolicy", "iam:TagRole", "iam:UntagRole",
      "iam:PutRolePolicy", "iam:DeleteRolePolicy", "iam:GetRolePolicy", "iam:ListRolePolicies", "iam:ListAttachedRolePolicies",
      "iam:ListInstanceProfilesForRole", "iam:ListRoleTags", "iam:PassRole",
    ]
    resources = ["arn:aws:iam::${local.account_id}:role/bet-ai-${each.key}-*"]
  }
  statement {
    sid       = "AttachPolicies"
    actions   = ["iam:AttachRolePolicy", "iam:DetachRolePolicy"]
    resources = ["arn:aws:iam::${local.account_id}:role/bet-ai-${each.key}-*"]
    condition {
      test     = "ArnLike"
      variable = "iam:PolicyARN"
      values   = ["arn:aws:iam::aws:policy/service-role/*", "arn:aws:iam::${local.account_id}:policy/bet-ai-${each.key}-*"]
    }
  }
  statement {
    sid       = "AppPolicies"
    actions   = ["iam:CreatePolicy", "iam:DeletePolicy", "iam:CreatePolicyVersion", "iam:DeletePolicyVersion", "iam:GetPolicy", "iam:GetPolicyVersion", "iam:ListPolicyVersions", "iam:TagPolicy"]
    resources = ["arn:aws:iam::${local.account_id}:policy/bet-ai-${each.key}-*"]
  }

  # Hard stops. Nothing in this role can touch identity providers, users, other apps' roles, or these roles.
  statement {
    sid    = "DenyIdentityAdmin"
    effect = "Deny"
    actions = [
      "iam:*User*", "iam:*Group*", "iam:*OpenIDConnectProvider*", "iam:*SAMLProvider*", "iam:*AccessKey*",
      "iam:*LoginProfile*", "iam:*MFADevice*", "iam:*AccountPasswordPolicy*", "iam:*AccountAlias*",
      "iam:PutRolePermissionsBoundary", "iam:DeleteRolePermissionsBoundary",
    ]
    resources = ["*"]
  }
  statement {
    sid     = "DenyOwnRoles"
    effect  = "Deny"
    actions = ["iam:*"]
    resources = [
      "arn:aws:iam::${local.account_id}:role/bet-ai-github-*",
      "arn:aws:iam::${local.account_id}:policy/bet-ai-github-*",
    ]
  }
  statement {
    sid       = "DenyAssumeAndRealMoneySecrets"
    effect    = "Deny"
    actions   = ["sts:AssumeRole", "sts:GetFederationToken", "secretsmanager:GetSecretValue"]
    resources = ["*"]
  }
}

resource "aws_iam_role" "apply" {
  for_each = local.apply_stages

  name                 = "bet-ai-github-apply-${each.key}"
  description          = "bet-ai GitHub Actions: terraform apply and web publish for ${each.key}"
  assume_role_policy   = data.aws_iam_policy_document.apply_trust[each.key].json
  max_session_duration = 3600
}

resource "aws_iam_role_policy" "apply" {
  for_each = local.apply_stages

  name   = "apply-${each.key}"
  role   = aws_iam_role.apply[each.key].id
  policy = data.aws_iam_policy_document.apply[each.key].json
}

output "github_plan_role_arn" {
  description = "Repository variable AWS_PLAN_ROLE."
  value       = one(aws_iam_role.plan[*].arn)
}

output "github_apply_role_arns" {
  description = "Repository variables AWS_ROLE_DEV, AWS_ROLE_TEST, AWS_ROLE_PROD."
  value       = { for k, r in aws_iam_role.apply : k => r.arn }
}
