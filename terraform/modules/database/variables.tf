variable "stage" {
  description = "Stage name (dev, test or prod)."
  type        = string
}

variable "vpc_id" {
  description = "VPC for the database security group."
  type        = string
}

variable "subnet_ids" {
  description = "Isolated subnets for the Aurora subnet group."
  type        = list(string)
}

variable "client_security_group_ids" {
  description = "Lambda security groups allowed to reach PostgreSQL on 5432, keyed by a static name (api, execution, worker). Nothing else can connect."
  type        = map(string)
}

variable "engine_version" {
  description = "Aurora PostgreSQL engine version. Must support min_capacity = 0 (16.3 or newer)."
  type        = string
  default     = "16.11"
}

variable "parameter_group_family" {
  description = "Cluster parameter group family matching engine_version."
  type        = string
  default     = "aurora-postgresql16"
}

variable "database_name" {
  description = "Initial database name."
  type        = string
  default     = "betai"
}

variable "master_username" {
  description = "Admin user (used only for migrations and creating IAM database users)."
  type        = string
  default     = "betai_admin"
}

variable "min_capacity" {
  description = "Minimum Aurora capacity units (ACU). 0 allows auto-pause when idle (dev, test)."
  type        = number
  default     = 0
}

variable "max_capacity" {
  description = "Maximum ACU."
  type        = number
  default     = 2
}

variable "seconds_until_auto_pause" {
  description = "Idle seconds before pausing (300 to 86400). Only used when min_capacity is 0."
  type        = number
  default     = 300
}

variable "instance_count" {
  description = "Aurora instances in the cluster (all serverless v2). 1 is enough for Stage 1."
  type        = number
  default     = 1
}

variable "backup_retention_days" {
  description = "Automated backup retention."
  type        = number
  default     = 1
}

variable "deletion_protection" {
  description = "Block deletion of the cluster (prod)."
  type        = bool
  default     = false
}

variable "protect_data" {
  description = "Production data safety: final snapshot on delete, KMS keys with a long deletion window, versioned and retained data bucket."
  type        = bool
  default     = false
}

variable "log_retention_days" {
  description = "Retention of the PostgreSQL log group."
  type        = number
  default     = 7
}

variable "final_snapshot" {
  description = "Take a final snapshot (named <stage>-final) when the cluster is deleted or replaced. On by default, also in dev. protect_data forces it on. The name is fixed: delete or rename the old snapshot before a second delete (docs/OPERATIONS.md 2.6)."
  type        = bool
  default     = true
}

variable "keep_automated_backups" {
  description = "Keep the automated backups after the cluster is deleted, until their retention ends. On by default, also in dev. protect_data forces it on."
  type        = bool
  default     = true
}
