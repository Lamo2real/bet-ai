# Remote state in S3 with native lockfile locking (Terraform 1.10 or newer).
# The bucket name, region and encryption are NOT committed: they come from a backend.hcl file
# (copy backend.hcl.example, fill in the bucket created by terraform/bootstrap), used like this:
#
#   terraform init -backend-config=backend.hcl
#
# For checks without AWS access use: terraform init -backend=false
terraform {
  backend "s3" {
    key = "bet-ai/test/terraform.tfstate"
  }
}
