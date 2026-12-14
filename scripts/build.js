// There is no bundler: the app is plain JS. "Build" checks every file parses
// and copies what a server needs into dist/ for deployment.
import { cpSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const files = ['server.js', ...readdirSync('lib').map((f) => `lib/${f}`), 'public/app.js'];
for (const file of files) execFileSync(process.execPath, ['--check', file]);

rmSync('dist', { recursive: true, force: true });
mkdirSync('dist');
for (const item of ['server.js', 'lib', 'public', 'package.json']) cpSync(item, `dist/${item}`, { recursive: true });
console.log(`Checked ${files.length} files. Output in dist/ (run: cd dist && node server.js)`);
