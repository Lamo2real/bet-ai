#!/usr/bin/env bash
# Offline checks for the Terraform code. No AWS credentials needed, nothing is applied.
# Usage: terraform/scripts/check.sh   (from anywhere)
set -u
root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root" || exit 1
fail=0
step() { printf '\n== %s\n' "$1"; }
run() { "$@" || { fail=1; echo "FAILED: $*"; }; }

step "terraform fmt -check -recursive"
run terraform fmt -check -recursive

step "terraform init -backend=false and validate (each env and bootstrap)"
for d in envs/dev envs/test envs/prod bootstrap; do
  echo "-- $d"
  (cd "$d" && terraform init -backend=false -input=false >/dev/null && terraform validate) || { fail=1; echo "FAILED: validate $d"; }
done

step "terraform test (child modules, bootstrap, envs)"
for d in modules/network modules/database modules/auth modules/api modules/execution modules/web modules/monitoring modules/ingestion modules/waf modules/ai bootstrap envs/dev envs/test envs/prod; do
  echo "-- $d"
  (cd "$d" && terraform init -backend=false -input=false >/dev/null && terraform test) || { fail=1; echo "FAILED: test $d"; }
done

step "optional: tflint"
if command -v tflint >/dev/null 2>&1; then run tflint --recursive; else echo "tflint not installed, skipped"; fi

step "optional: checkov"
if command -v checkov >/dev/null 2>&1; then run checkov -d . --framework terraform --quiet --compact; else echo "checkov not installed, skipped"; fi

if [ "$fail" -eq 0 ]; then printf '\nALL CHECKS PASSED\n'; else printf '\nSOME CHECKS FAILED\n'; fi
exit "$fail"
