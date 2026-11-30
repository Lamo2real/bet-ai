// Runs the offline Terraform checks (fmt, validate, terraform test) on any operating system.
// No AWS account or credentials are needed. Requires Terraform 1.11 or newer on PATH.
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const windows = process.platform === 'win32';
const probe = spawnSync('terraform', ['-version'], { stdio: 'ignore', shell: windows });
if (probe.status !== 0) {
  console.error('Terraform is not installed (or not on PATH). Install Terraform 1.11 or newer from https://developer.hashicorp.com/terraform/install and try again.');
  process.exit(1);
}

const [cmd, args] = windows
  ? ['powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'terraform', 'scripts', 'check.ps1')]]
  : ['bash', [join(root, 'terraform', 'scripts', 'check.sh')]];
const run = spawnSync(cmd, args, { cwd: root, stdio: 'inherit' });
process.exit(run.status ?? 1);
