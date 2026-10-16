import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { stat } from 'node:fs/promises';
import { assert } from './domain.mjs';
const run = promisify(execFile);
export async function revealInFinder(file) {
  assert(process.platform === 'darwin', 'Show in Finder is available on macOS.', 501);
  await assertLocalFile(file);
  // No shell and no client-provided paths: callers resolve a stored asset ID.
  await run('/usr/bin/open', ['-R', file]);
}
export async function assertLocalFile(file) {
  try { assert((await stat(file)).isFile(), 'The local media file is unavailable.', 404); }
  catch (error) { if (error.code === 'ENOENT') throw Object.assign(new Error('The local media file is unavailable.'), {status:404}); throw error; }
}
