locals {
  origins = concat([var.web_origin], var.extra_callback_origins)

  # How long the temporary password works, as the welcome email says it. The policy below has the real
  # number (a literal, because apps/web policy.test.ts reads it); the Terraform test checks they agree.
  temporary_password_days = 3

  # The welcome email and the code email. Cognito sends the HTML as written. It fills in {username} and
  # {####} (both are required in the invite) and the page address is filled in here.
  invite_subject = "You are invited to Edgeline"
  invite_html = templatefile("${path.module}/templates/invite.html.tftpl", {
    app_url    = var.web_origin
    valid_days = local.temporary_password_days
  })
  code_subject = "Your Edgeline code"
  code_html    = templatefile("${path.module}/templates/code.html.tftpl", {})

  use_own_sender = var.ses_from_email != ""
}

# Cognito user pool for a single private owner. Nobody can sign themselves up.
resource "aws_cognito_user_pool" "this" {
  name                     = "bet-ai-${var.stage}"
  username_attributes      = ["email"]
  auto_verified_attributes = ["email"]
  mfa_configuration        = var.mfa_configuration
  deletion_protection      = var.deletion_protection ? "ACTIVE" : "INACTIVE"
  user_pool_tier           = var.threat_protection ? "PLUS" : "ESSENTIALS"

  username_configuration {
    case_sensitive = false
  }

  # Self sign-up off: only an administrator can create users.
  admin_create_user_config {
    allow_admin_create_user_only = true

    # In-place change: the welcome email. Plain words, one big button, the password in large type.
    invite_message_template {
      email_subject = local.invite_subject
      email_message = local.invite_html
      sms_message   = "Your Edgeline username is {username} and your temporary password is {####}"
    }
  }

  # The code email (confirm an address, reset a password). A code, never a link.
  verification_message_template {
    default_email_option = "CONFIRM_WITH_CODE"
    email_subject        = local.code_subject
    email_message        = local.code_html
  }

  # Sender: Cognito's own address unless an address verified in Amazon SES is given (ses_from_email).
  # The default sender is limited to 50 emails a day for the whole AWS account.
  email_configuration {
    email_sending_account = local.use_own_sender ? "DEVELOPER" : "COGNITO_DEFAULT"
    from_email_address    = local.use_own_sender ? var.ses_from_email : null
    source_arn            = local.use_own_sender ? var.ses_identity_arn : null
  }

  # The sign-in screens show these rules: keep apps/web/src/auth/cognito/policy.ts in step
  # (policy.test.ts reads this block and fails when they differ).
  password_policy {
    minimum_length                   = 14
    require_lowercase                = true
    require_uppercase                = true
    require_numbers                  = true
    require_symbols                  = true
    temporary_password_validity_days = 3 # keep in step with local.temporary_password_days (shown in the welcome email)
  }

  # Authenticator app codes (TOTP) only. SMS is weaker and costs money.
  software_token_mfa_configuration {
    enabled = true
  }

  account_recovery_setting {
    recovery_mechanism {
      name     = "verified_email"
      priority = 1
    }
  }

  schema {
    name                = "email"
    attribute_data_type = "String"
    required            = true
    mutable             = true

    string_attribute_constraints {
      min_length = 0
      max_length = 2048
    }
  }

  dynamic "user_pool_add_ons" {
    for_each = var.threat_protection ? [1] : []

    content {
      advanced_security_mode = "ENFORCED"
    }
  }

  lifecycle {
    # The schema cannot be changed in place after creation.
    ignore_changes = [schema]

    # Fail at plan, not at apply, when a sender is given without the SES identity it belongs to.
    precondition {
      condition     = var.ses_from_email == "" || var.ses_identity_arn != ""
      error_message = "ses_from_email needs ses_identity_arn (the ARN of the verified SES identity). Set both, or neither."
    }
  }
}

resource "aws_cognito_user_pool_domain" "this" {
  domain       = var.domain_prefix
  user_pool_id = aws_cognito_user_pool.this.id
}

# Public SPA client: no secret. bet-ai's own sign-in screens use SRP (USER_SRP_AUTH) and refresh
# tokens through the user pool API. The code flow with PKCE stays for the old Hosted UI callback.
resource "aws_cognito_user_pool_client" "web" {
  name         = "bet-ai-${var.stage}-web"
  user_pool_id = aws_cognito_user_pool.this.id

  generate_secret = false

  explicit_auth_flows = ["ALLOW_USER_SRP_AUTH", "ALLOW_REFRESH_TOKEN_AUTH"]

  # Only `email` is writable by the client. A signed-in person cannot change their own name through the
  # user pool API (only the owner renames people, through the identity function, which uses
  # AdminUpdateUserAttributes and is not limited by this list). `email` stays in the list because Cognito
  # rejected a list without it on the real pool (InvalidParameterException: Invalid write attributes,
  # Deploy run 50140756605). A new email still needs a code sent to it (auto_verified_attributes).
  write_attributes = ["email"]

  allowed_oauth_flows_user_pool_client = true
  allowed_oauth_flows                  = ["code"]
  allowed_oauth_scopes                 = ["openid", "email", "profile"]
  callback_urls                        = [for o in local.origins : "${o}/auth/callback"]
  logout_urls                          = [for o in local.origins : "${o}/"]
  supported_identity_providers         = ["COGNITO"]

  prevent_user_existence_errors = "ENABLED"
  enable_token_revocation       = true

  # Minutes to finish a sign-in step (new password, sign-in code). The default of 3 is too short to install
  # an authenticator app; 15 is the maximum.
  auth_session_validity = 15

  access_token_validity  = 60
  id_token_validity      = 60
  refresh_token_validity = var.stage == "prod" ? 7 : 30

  token_validity_units {
    access_token  = "minutes"
    id_token      = "minutes"
    refresh_token = "days"
  }
}

# ---------- The administrator ----------
# The group `admin` is what makes someone the administrator: its name appears in every access token
# (`cognito:groups`) and the API and the identity function both check it. It holds one person. Nothing
# in the app can add someone to it, so a new administrator is a deliberate change here.
resource "aws_cognito_user_group" "admin" {
  name         = "admin"
  user_pool_id = aws_cognito_user_pool.this.id
  description  = "The one administrator: adds and removes people and manages their data."
}

# Created only when an email is given (TF_VAR_admin_email, a GitHub variable, never committed).
# Cognito emails a temporary password. The person is then asked to set up an authenticator app.
resource "aws_cognito_user" "admin" {
  count = var.admin_email == "" ? 0 : 1

  user_pool_id             = aws_cognito_user_pool.this.id
  username                 = var.admin_email
  desired_delivery_mediums = ["EMAIL"]

  attributes = {
    email          = var.admin_email
    email_verified = "true"
  }

  lifecycle {
    # After the first sign-in Cognito owns the password and the status.
    ignore_changes = [password, temporary_password]
  }
}

resource "aws_cognito_user_in_group" "admin" {
  count = var.admin_email == "" ? 0 : 1

  user_pool_id = aws_cognito_user_pool.this.id
  group_name   = aws_cognito_user_group.admin.name
  username     = aws_cognito_user.admin[0].username
}
