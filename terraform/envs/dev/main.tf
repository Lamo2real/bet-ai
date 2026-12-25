# Stage: dev. Cheapest settings: no NAT, Aurora Serverless v2 that pauses when idle.
locals {
  stage = "dev"

  # Per-stage settings (the stage configuration).
  config = {
    network = {
      cidr                        = "10.40.0.0/16"
      nat_gateway_count           = 0
      interface_endpoint_az_count = 1
      flow_logs_enabled           = false
    }
    database = {
      min_capacity             = 0
      max_capacity             = 2
      seconds_until_auto_pause = 300
      instance_count           = 1
      backup_retention_days    = 1
      deletion_protection      = false
      protect_data             = false
    }
    auth = {
      domain_prefix          = "bet-ai-dev"
      mfa_configuration      = "OPTIONAL"
      threat_protection      = false
      extra_callback_origins = ["http://localhost:5173"]
    }
    api = {
      throttle_rate_limit  = 20
      throttle_burst_limit = 40
      lambda_memory_mb     = 512
    }
    # AWS WAF on CloudFront. Off by default in every stage: the design plans it before LIVE mode (Stage 7).
    waf = {
      enabled               = false
      rate_limit_per_ip     = 1000
      api_rate_limit_per_ip = 300
      log_retention_days    = 7
    }
    log_retention_days = 7
    monthly_budget_usd = 50
  }

  cognito_domain_prefix = coalesce(var.cognito_domain_prefix, local.config.auth.domain_prefix)
  nat_gateway_count     = var.nat_gateway_count != null ? var.nat_gateway_count : local.config.network.nat_gateway_count
  monthly_budget_usd    = var.monthly_budget_usd != null ? var.monthly_budget_usd : local.config.monthly_budget_usd
  waf_enabled           = var.waf_enabled != null ? var.waf_enabled : local.config.waf.enabled

  # Deterministic name so the execution queue policy can name the API role without a dependency cycle.
  api_role_arn = "arn:aws:iam::${data.aws_caller_identity.current.account_id}:role/bet-ai-${local.stage}-api"
}

provider "aws" {
  region = var.region

  default_tags {
    tags = {
      project    = "bet-ai"
      stage      = local.stage
      managed-by = "terraform"
    }
  }
}

data "aws_caller_identity" "current" {}

module "network" {
  source = "../../modules/network"

  stage                       = local.stage
  region                      = var.region
  cidr                        = local.config.network.cidr
  nat_gateway_count           = local.nat_gateway_count
  interface_endpoint_az_count = local.config.network.interface_endpoint_az_count
  flow_logs_enabled           = local.config.network.flow_logs_enabled
  log_retention_days          = local.config.log_retention_days
}

module "database" {
  source = "../../modules/database"

  stage                     = local.stage
  vpc_id                    = module.network.vpc_id
  subnet_ids                = module.network.database_subnet_ids
  client_security_group_ids = module.network.lambda_security_group_ids
  min_capacity              = local.config.database.min_capacity
  max_capacity              = local.config.database.max_capacity
  seconds_until_auto_pause  = local.config.database.seconds_until_auto_pause
  instance_count            = local.config.database.instance_count
  backup_retention_days     = local.config.database.backup_retention_days
  deletion_protection       = local.config.database.deletion_protection
  protect_data              = local.config.database.protect_data
  log_retention_days        = local.config.log_retention_days
}

# CloudFront web ACL. Its resources set region = "us-east-1" themselves (a CLOUDFRONT scope rule).
module "waf" {
  source = "../../modules/waf"
  count  = local.waf_enabled ? 1 : 0

  stage                 = local.stage
  rate_limit_per_ip     = local.config.waf.rate_limit_per_ip
  api_rate_limit_per_ip = local.config.waf.api_rate_limit_per_ip
  log_retention_days    = local.config.waf.log_retention_days
}

# The web module goes first: its CloudFront domain is the CORS origin and the Cognito callback.
module "web" {
  source = "../../modules/web"

  stage                  = local.stage
  region                 = var.region
  cognito_domain_prefix  = local.cognito_domain_prefix
  api_connect_origin     = var.api_connect_origin
  custom_domain_name     = var.web_domain_name
  custom_certificate_arn = var.web_certificate_arn
  protect_data           = local.config.database.protect_data
  web_acl_arn            = local.waf_enabled ? module.waf[0].web_acl_arn : ""
}

module "auth" {
  source = "../../modules/auth"

  stage                  = local.stage
  region                 = var.region
  web_origin             = module.web.web_origin
  extra_callback_origins = local.config.auth.extra_callback_origins
  domain_prefix          = local.cognito_domain_prefix
  mfa_configuration      = local.config.auth.mfa_configuration
  threat_protection      = local.config.auth.threat_protection
  deletion_protection    = local.config.database.protect_data
  admin_email            = var.admin_email
  ses_from_email         = var.ses_from_email
  ses_identity_arn       = var.ses_identity_arn
}

module "execution" {
  source = "../../modules/execution"

  stage                  = local.stage
  region                 = var.region
  subnet_ids             = module.network.lambda_subnet_ids
  security_group_id      = module.network.lambda_security_group_ids["execution"]
  api_role_arn           = local.api_role_arn
  zip_path               = var.api_zip_path
  db_host                = module.database.endpoint
  db_name                = module.database.database_name
  db_cluster_resource_id = module.database.cluster_resource_id
  log_retention_days     = local.config.log_retention_days
  protect_data           = local.config.database.protect_data

  reconcile_schedule_enabled = var.reconcile_schedule_enabled
}

# The optional AI analyst (ADR 0020): empty key secrets, a queue, a results bucket and the analyst
# Lambda outside the VPC (the API has no internet route). Nothing existing is replaced.
module "ai" {
  source = "../../modules/ai"

  stage                   = local.stage
  region                  = var.region
  api_role_arn            = local.api_role_arn
  queue_kms_key_arn       = module.execution.queue_kms_key_arn
  bookmaker_secret_prefix = module.execution.bookmaker_secret_prefix
  zip_path                = var.api_zip_path
  log_retention_days      = local.config.log_retention_days
  protect_data            = local.config.database.protect_data
}

module "api" {
  source = "../../modules/api"

  stage                   = local.stage
  region                  = var.region
  subnet_ids              = module.network.lambda_subnet_ids
  security_group_id       = module.network.lambda_security_group_ids["api"]
  zip_path                = var.api_zip_path
  memory_mb               = local.config.api.lambda_memory_mb
  throttle_rate_limit     = local.config.api.throttle_rate_limit
  throttle_burst_limit    = local.config.api.throttle_burst_limit
  user_pool_id            = module.auth.user_pool_id
  user_pool_arn           = module.auth.user_pool_arn
  client_id               = module.auth.client_id
  issuer_url              = module.auth.issuer_url
  hosted_domain_url       = module.auth.hosted_domain_url
  web_origin              = module.web.web_origin
  extra_cors_origins      = local.config.auth.extra_callback_origins
  web_bucket_name         = module.web.bucket_name
  db_host                 = module.database.endpoint
  db_name                 = module.database.database_name
  db_cluster_resource_id  = module.database.cluster_resource_id
  execution_queue_arn     = module.execution.queue_arn
  execution_queue_url     = module.execution.queue_url
  queue_kms_key_arn       = module.execution.queue_kms_key_arn
  bookmaker_secret_prefix = module.execution.bookmaker_secret_prefix
  bookmaker_kms_key_arn   = module.execution.bookmaker_kms_key_arn
  ai_queue_arn            = module.ai.queue_arn
  ai_queue_url            = module.ai.queue_url
  ai_results_bucket_name  = module.ai.results_bucket_name
  ai_results_bucket_arn   = module.ai.results_bucket_arn
  ai_secret_arns          = module.ai.secret_arns
  ai_secret_prefix        = module.ai.secret_prefix
  log_retention_days      = local.config.log_retention_days
}

module "ingestion" {
  source = "../../modules/ingestion"

  stage              = local.stage
  subnet_ids         = module.network.lambda_subnet_ids
  security_group_id  = module.network.lambda_security_group_ids["worker"]
  queue_kms_key_arn  = module.execution.queue_kms_key_arn
  zip_path           = var.worker_zip_path
  schedules_enabled  = var.ingestion_schedules_enabled
  log_retention_days = local.config.log_retention_days
}

module "monitoring" {
  source = "../../modules/monitoring"

  stage = local.stage

  api_id = module.api.api_id
  lambda_function_names = {
    api       = module.api.function_name
    execution = module.execution.function_name
    reconcile = module.execution.reconcile_function_name
    worker    = module.ingestion.worker_function_name
    ai        = module.ai.analyst_function_name
  }
  dead_letter_queue_names = {
    execution = module.execution.dlq_name
    ingestion = module.ingestion.dlq_name
    ai        = module.ai.dlq_name
  }
  db_cluster_id = module.database.cluster_id

  api_log_group_name       = module.api.log_group_name
  database_can_pause       = local.config.database.min_capacity == 0
  reconcile_log_group_name = module.execution.reconcile_log_group_name
  alarm_email              = var.alarm_email
  monthly_budget_usd       = local.monthly_budget_usd
}
