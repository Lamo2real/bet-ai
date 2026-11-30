// One-time (and safe to repeat) project setup: `npm run setup`.
//
//   1. checks Node and finds Python 3.13 or newer
//   2. creates backend/.venv if it is missing
//   3. installs the backend packages (".[db,dev]") into it
//   4. runs `npm ci` if the web dependencies are not installed yet
//
// Running it again is harmless: finished steps are skipped or finish in seconds.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const backend = join(root, 'backend');
const windows = process.platform === 'win32';
const TOTAL = 4;

const say = (n, text) => console.log(`\n[${n}/${TOTAL}] ${text}`);
function fail(title, lines) {
  console.error(`\nSETUP STOPPED: ${title}`);
  for (const line of lines) console.error(`  ${line}`);
  console.error('\nFix that, then run `npm run setup` again. It is safe to repeat.');
  process.exit(1);
}
const run = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: 'utf8', ...opts });

// 1. Node and Python
say(1, 'Checking your tools');
const nodeMajor = Number(process.versions.node.split('.')[0]);
if (nodeMajor < 22) {
  fail(`Node.js ${process.versions.node} is too old.`, [
    'bet-ai needs Node.js 22 or newer.',
    'Install it from https://nodejs.org (choose version 22 or newer), then open a new terminal.',
  ]);
}
console.log(`  Node.js ${process.versions.node}: ok`);

const candidates = windows
  ? [['py', '-3.13'], ['py', '-3'], ['python'], ['python3']]
  : [['python3.13'], ['python3'], ['python']];
let basePython = null;
let seen = null;
for (const [cmd, ...pre] of candidates) {
  const r = run(cmd, [...pre, '-c', 'import sys; print("%d.%d" % sys.version_info[:2])']);
  if (r.status === 0) {
    const version = r.stdout.trim();
    seen ??= version;
    const [major, minor] = version.split('.').map(Number);
    if (major > 3 || (major === 3 && minor >= 13)) {
      basePython = { cmd, pre, version };
      break;
    }
  }
}
const venvPython = () => [join(backend, '.venv', 'Scripts', 'python.exe'), join(backend, '.venv', 'bin', 'python')].find(existsSync);
if (!basePython && !venvPython()) {
  fail(seen ? `Python ${seen} was found, but bet-ai needs Python 3.13 or newer.` : 'Python was not found.', [
    'Install Python 3.13 from https://www.python.org/downloads/ .',
    windows
      ? 'On Windows tick "Add python.exe to PATH" in the installer, then open a new terminal.'
      : 'On macOS use `brew install python@3.13`; on Debian or Ubuntu use your package manager or pyenv.',
    'Check it with: python --version (or python3 --version).',
  ]);
}
if (basePython) console.log(`  Python ${basePython.version}: ok`);

// 2. Virtual environment
say(2, 'Creating the backend Python environment (backend/.venv)');
if (venvPython()) {
  console.log('  Already exists, keeping it.');
} else {
  const r = run(basePython.cmd, [...basePython.pre, '-m', 'venv', '.venv'], { cwd: backend, stdio: 'inherit' });
  if (r.status !== 0 || !venvPython()) {
    fail('Could not create the Python environment.', [
      'On Debian or Ubuntu you may need: sudo apt install python3-venv',
      'Delete the folder backend/.venv if it is half-created, then try again.',
    ]);
  }
  console.log('  Created.');
}

// 3. Backend packages
say(3, 'Installing the backend packages (the first time takes a few minutes: it downloads a local PostgreSQL)');
const pip = run(venvPython(), ['-m', 'pip', 'install', '--disable-pip-version-check', '-e', '.[db,dev]'], { cwd: backend, stdio: 'inherit' });
if (pip.status !== 0) {
  fail('Installing the backend packages failed.', [
    'Read the last error lines above. The usual causes are no internet connection or a company proxy.',
    'Check your connection and try again. If it keeps failing, delete backend/.venv and re-run.',
  ]);
}
console.log('  Backend packages are installed.');

// 4. Web packages
say(4, 'Checking the web dependencies');
if (existsSync(join(root, 'node_modules', '.package-lock.json'))) {
  console.log('  Already installed, skipping npm ci.');
} else {
  console.log('  Running npm ci ...');
  const npm = run(windows ? 'npm.cmd' : 'npm', ['ci'], { cwd: root, stdio: 'inherit', shell: windows });
  if (npm.status !== 0) {
    fail('npm ci failed.', [
      'If you saw EPERM or "operation not permitted" on Windows: stop any running `npm run dev` (Ctrl+C), close editors that watch the folder, and retry.',
      'If you saw a network error: check your internet connection.',
    ]);
  }
}

console.log('\nSetup finished. Start the app with:  npm run dev');
console.log('Then open http://localhost:5173 in your browser.');
