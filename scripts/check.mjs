// Work in source archives too, without Git or a dependency installation.
import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const files = ['server.mjs'];
for (const folder of ['lib', 'public', 'scripts', 'tests']) {
  for (const file of readdirSync(folder, { recursive: true })) {
    if (/\.[cm]?js$/.test(file)) files.push(folder + '/' + file);
  }
}
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(1);
}
console.log(`Syntax checked ${files.length} files.`);
