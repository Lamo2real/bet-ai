# Offline checks for the Terraform code. No AWS credentials needed, nothing is applied.
# Usage: pwsh terraform/scripts/check.ps1   (or powershell -File ...)
$ErrorActionPreference = 'Continue'
$root = Resolve-Path (Join-Path $PSScriptRoot '..')
Set-Location $root
$script:failed = $false

function Step($name) { Write-Host "`n== $name" }
function Invoke-Check($label, [scriptblock]$block) {
  & $block
  if ($LASTEXITCODE -ne 0) { $script:failed = $true; Write-Host "FAILED: $label" }
}

Step 'terraform fmt -check -recursive'
Invoke-Check 'fmt' { terraform fmt -check -recursive }

Step 'terraform init -backend=false and validate (each env and bootstrap)'
foreach ($d in 'envs/dev', 'envs/test', 'envs/prod', 'bootstrap') {
  Write-Host "-- $d"
  Push-Location $d
  Invoke-Check "init $d" { terraform init -backend=false -input=false | Out-Null }
  Invoke-Check "validate $d" { terraform validate }
  Pop-Location
}

Step 'terraform test (child modules, bootstrap, envs)'
foreach ($d in 'modules/network', 'modules/database', 'modules/auth', 'modules/api', 'modules/execution', 'modules/web', 'modules/monitoring', 'modules/ingestion', 'modules/waf', 'bootstrap', 'envs/dev', 'envs/test', 'envs/prod') {
  Write-Host "-- $d"
  Push-Location $d
  Invoke-Check "init $d" { terraform init -backend=false -input=false | Out-Null }
  Invoke-Check "test $d" { terraform test }
  Pop-Location
}

Step 'optional: tflint'
if (Get-Command tflint -ErrorAction SilentlyContinue) { Invoke-Check 'tflint' { tflint --recursive } } else { Write-Host 'tflint not installed, skipped' }

Step 'optional: checkov'
if (Get-Command checkov -ErrorAction SilentlyContinue) { Invoke-Check 'checkov' { checkov -d . --framework terraform --quiet --compact } } else { Write-Host 'checkov not installed, skipped' }

if ($script:failed) { Write-Host "`nSOME CHECKS FAILED"; exit 1 } else { Write-Host "`nALL CHECKS PASSED" }
