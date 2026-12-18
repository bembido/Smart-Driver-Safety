// Copies ONLY the files of the website into dist/ so that a deploy never publishes
// anything else from the project folder (documents, audio, drafts, tests).
// Run: node tools/build-site.mjs   then deploy the dist/ folder.
import { rmSync, mkdirSync, cpSync, existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'dist');
// the site = the service worker's APP list + its own files + host config
const sw = readFileSync(join(root, 'sw.js'), 'utf8');
const app = [...sw.match(/const APP = \[([\s\S]*?)\];/)[1].matchAll(/'([^']+)'/g)].map(m => m[1]).filter(f => f !== './');
const files = ['index.html', 'research.html', 'sw.js', '_headers', ...app];

rmSync(out, { recursive: true, force: true });
for (const f of new Set(files)) {
  const src = join(root, f);
  if (!existsSync(src)) { console.error('missing: ' + f); process.exitCode = 1; continue; }
  mkdirSync(dirname(join(out, f)), { recursive: true });
  cpSync(src, join(out, f));
}
console.log(`dist/: ${new Set(files).size} files`);
