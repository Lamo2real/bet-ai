// Prints the viewport by page result table (markdown) from e2e/.artifacts/results.json.
// Usage: node e2e/support/summarize.mjs
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { WEB_ROOT } from './env.mjs';

const data = JSON.parse(readFileSync(join(WEB_ROOT, 'e2e', '.artifacts', 'results.json'), 'utf8'));
const rows = new Map();
const totals = {};
const walk = (suite, file) => {
  for (const spec of suite.specs ?? []) {
    for (const t of spec.tests) {
      const project = t.projectName;
      const status = t.status === 'expected' ? 'pass' : t.status === 'skipped' ? 'skip' : 'FAIL';
      totals[project] ??= { pass: 0, FAIL: 0, skip: 0 };
      totals[project][status]++;
      const m = /^(\w+) @ (.+)$/.exec(spec.title);
      if (file === 'responsive.spec.ts' && m) {
        if (!rows.has(m[2])) rows.set(m[2], {});
        rows.get(m[2])[m[1]] = status;
      }
    }
  }
  for (const s of suite.suites ?? []) walk(s, file);
};
for (const s of data.suites) walk(s, s.file);
const pages = ['overview', 'picks', 'bets', 'accounts', 'performance', 'settings', 'health', 'help'];
console.log(`| Viewport | ${pages.join(' | ')} |`);
console.log(`|---|${pages.map(() => '---').join('|')}|`);
for (const [vp, r] of rows) console.log(`| ${vp} | ${pages.map((p) => r[p] ?? '-').join(' | ')} |`);
console.log('\n' + JSON.stringify(totals));
