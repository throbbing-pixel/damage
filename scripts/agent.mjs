import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export async function runAgent(args, { base = process.env.DAMAGE_URL || 'http://127.0.0.1:4180', fetchImpl = fetch } = {}) {
  const url = new URL(base);
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('DAMAGE_URL must be a local HTTP server origin.');
  const [command, projectId, planPath, previewToken] = args;
  if (!['discover', 'projects', 'inspect', 'import', 'preview', 'apply'].includes(command)) throw new Error('Usage: node scripts/agent.mjs discover | projects | inspect PROJECT_ID | import PROJECT_ID FILE | preview PROJECT_ID PLAN.json | apply PROJECT_ID PLAN.json PREVIEW_TOKEN');
  if (['inspect', 'import', 'preview', 'apply'].includes(command) && !/^[a-f0-9-]{36}$/.test(projectId || '')) throw new Error('Provide a project UUID from the projects command.');
  if (command === 'apply' && !/^[a-f0-9]{64}$/.test(previewToken || '')) throw new Error('Apply requires the previewToken from a successful preview.');
  let endpoint = '/api/agent/v1', body, mediaType;
  if (command === 'projects') endpoint += '/projects';
  if (command === 'inspect') endpoint += '/projects/' + projectId;
  if (command === 'import') {
    if (!planPath) throw new Error('Provide a media file path.');
    const info = await stat(planPath);
    mediaType = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.mp4': 'video/mp4', '.webm': 'video/webm', '.wav': 'audio/wav', '.mp3': 'audio/mpeg' }[path.extname(planPath).toLowerCase()];
    if (!info.isFile() || info.size > 100 * 1024 * 1024 || !mediaType) throw new Error('Choose a supported media file up to 100 MB.');
    body = await readFile(planPath); endpoint = `/api/projects/${projectId}/assets?name=${encodeURIComponent(path.basename(planPath))}`;
  }
  if (['preview', 'apply'].includes(command)) {
    if (!planPath) throw new Error('Provide a JSON plan file.');
    const plan = JSON.parse(await readFile(planPath, 'utf8'));
    body = { ...plan, dryRun: command === 'preview', ...(command === 'apply' ? { previewToken } : {}) };
    endpoint += `/projects/${projectId}/prompt-batches`;
  }
  const response = await fetchImpl(url.origin + endpoint, { method: body ? 'POST' : 'GET', headers: { Origin: url.origin, ...(body ? { 'Content-Type': mediaType || 'application/json' } : {}) }, ...(body ? { body: mediaType ? body : JSON.stringify(body) } : {}), signal: AbortSignal.timeout(120000) });
  const result = await response.json();
  return { ok: response.ok, result };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { ok, result } = await runAgent(process.argv.slice(2));
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    if (!ok) process.exitCode = 1;
  } catch (error) { process.stderr.write(error.message + '\n'); process.exitCode = 1; }
}
