import { spawn } from 'node:child_process';
import { mkdir, open } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { DAMAGE_ROOT, DAMAGE_URL, isDamage } from '../lib/identity.mjs';

export async function status(url = DAMAGE_URL) {
  try {
    const response = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1500), redirect: 'error' });
    const health = response.ok ? await response.json().catch(() => null) : null;
    return isDamage(health) ? { state: 'running', pid: health.pid } : { state: 'occupied' };
  } catch (error) {
    if (error.cause?.code === 'ECONNREFUSED') return { state: 'stopped' };
    throw new Error(`Cannot check ${url}: ${error.cause?.code || error.message}. No process was changed.`);
  }
}
function conflict(url) { return new Error(`${url} is occupied by another app or checkout. Damage will not stop it or switch ports. Free port 4180 before starting Damage.`); }

export async function start() {
  const current = await status();
  if (current.state === 'running') return `Damage is already running at ${DAMAGE_URL} (PID ${current.pid}).`;
  if (current.state === 'occupied') throw conflict(DAMAGE_URL);
  const logDir = path.join(DAMAGE_ROOT, '.run');
  await mkdir(logDir, { recursive: true });
  const logPath = path.join(logDir, 'damage.log');
  const log = await open(logPath, 'a', 0o600);
  let exited = false, failure;
  let child;
  try {
    child = spawn(process.execPath, ['--env-file-if-exists=.env', 'server.mjs'], {
      cwd: DAMAGE_ROOT, detached: true, stdio: ['ignore', log.fd, log.fd],
    });
    child.on('error', error => { failure = error; });
    child.on('exit', () => { exited = true; });
    child.unref();
  } finally { await log.close(); }
  for (let attempt = 0; attempt < 50; attempt++) {
    await delay(100);
    const current = await status();
    if (current.state === 'running') return `Damage is running in the background at ${DAMAGE_URL} (PID ${current.pid}).`;
    if (current.state === 'occupied') throw conflict(DAMAGE_URL);
    if (failure || exited) throw new Error(`Damage could not start. ${failure?.message || `See ${logPath}.`}`);
  }
  throw new Error(`Damage did not become ready in time. See ${logPath}; check npm run status before retrying.`);
}

export async function stop(url = DAMAGE_URL) {
  const current = await status(url);
  if (current.state === 'stopped') return 'Damage is already stopped.';
  if (current.state === 'occupied') throw conflict(url);
  // Identity is verified through Damage's own health endpoint. Never kill by
  // port number, guessed command name, or an unverified stale PID file.
  try { process.kill(current.pid, 'SIGTERM'); }
  catch (error) { if (error.code !== 'ESRCH') throw error; }
  for (let attempt = 0; attempt < 600; attempt++) {
    try { process.kill(current.pid, 0); }
    catch (error) { if (error.code === 'ESRCH') return 'Damage stopped.'; throw error; }
    await delay(250);
  }
  throw new Error('Damage is still finishing an active request. It was not force-killed; check npm run status before restarting.');
}

async function main() {
  const command = process.argv[2] || 'start';
  if (command === 'start') console.log(await start());
  else if (command === 'stop') console.log(await stop());
  else if (command === 'restart') { console.log(await stop()); console.log(await start()); }
  else if (command === 'status') {
    const current = await status();
    if (current.state === 'occupied') throw conflict(DAMAGE_URL);
    console.log(current.state === 'running' ? `Damage is running at ${DAMAGE_URL} (PID ${current.pid}).` : `Damage is stopped. Start it with npm start; its address is always ${DAMAGE_URL}.`);
  } else throw new Error('Use start, stop, restart, or status.');
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
