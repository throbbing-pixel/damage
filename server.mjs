import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { Store } from './lib/store.mjs';
import { assert, models, validateDraft, createPayload } from './lib/domain.mjs';
import { DAMAGE_HOST, DAMAGE_PORT, DAMAGE_URL, DAMAGE_INSTANCE } from './lib/identity.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const apiBase = 'https://ark.ap-southeast.bytepluses.com/api/v3/contents/generations/tasks';
const mimeTypes = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
async function body(req, limit = 2 * 1024 * 1024) {
  const parts = []; let size = 0;
  for await (const part of req) { size += part.length; assert(size <= limit, 'Upload is too large.', 413); parts.push(part); }
  return Buffer.concat(parts);
}
async function jsonBody(req) { try { return JSON.parse((await body(req)).toString()); } catch (e) { if (e.status) throw e; throw Object.assign(new Error('Invalid JSON.'), { status: 400 }); } }
function json(res, value, code = 200) { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value)); }
async function serveFile(req, res, file, mime, download) {
  const info = await stat(file);
  const headers = { 'Content-Type': mime, 'Content-Length': info.size, 'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff' };
  if (download) headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(download)}`;
  const range = req.headers.range;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    assert(match && (match[1] || match[2]), 'Invalid range.', 416);
    const start = match[1] ? Number(match[1]) : Math.max(0, info.size - Number(match[2]));
    const end = match[1] && match[2] ? Math.min(Number(match[2]), info.size - 1) : info.size - 1;
    assert(start <= end && start < info.size, 'Invalid range.', 416);
    res.writeHead(206, { ...headers, 'Content-Length': end - start + 1, 'Content-Range': `bytes ${start}-${end}/${info.size}` });
    createReadStream(file, { start, end }).pipe(res);
  } else { res.writeHead(200, headers); createReadStream(file).pipe(res); }
}
export function createServer({ dataDir = path.join(here, 'data/projects'), apiKey = process.env.ARK_API_KEY || '', fetchImpl = fetch } = {}) {
  const store = new Store(dataDir); let mutation = Promise.resolve();
  async function provider(suffix = '', payload) {
    assert(apiKey, 'Add ARK_API_KEY to .env and restart the app to connect BytePlus.', 503);
    const response = await fetchImpl(apiBase + suffix, { method: payload ? 'POST' : 'GET', headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' }, ...(payload ? { body: JSON.stringify(payload) } : {}), signal: AbortSignal.timeout(60000) });
    const data = await response.json();
    assert(response.ok, data.error?.message || 'BytePlus request failed.', 502);
    return data;
  }
  async function route(req, res, url) {
    const parts = url.pathname.split('/').filter(Boolean);
    if (req.method === 'GET' && url.pathname === '/api/health') return json(res, { app: 'damage', instance: DAMAGE_INSTANCE, pid: process.pid });
    if (req.method === 'GET' && url.pathname === '/api/config') return json(res, { connected: Boolean(apiKey), models });
    if (url.pathname === '/api/projects') {
      if (req.method === 'GET') return json(res, await store.list());
      if (req.method === 'POST') return json(res, await store.create((await jsonBody(req)).name), 201);
    }
    if (parts[0] === 'api' && parts[1] === 'projects' && parts[2]) {
      const project = await store.get(parts[2]);
      if (parts.length === 3 && req.method === 'GET') return json(res, project);
      if (parts.length === 3 && req.method === 'PATCH') {
        const patch = await jsonBody(req);
        if (patch.name !== undefined) { assert(typeof patch.name === 'string' && patch.name.trim() && patch.name.length <= 100, 'Invalid project name.'); project.name = patch.name.trim(); }
        if (patch.draft !== undefined) project.draft = validateDraft(patch.draft);
        return json(res, await store.save(project));
      }
      if (parts[3] === 'export' && req.method === 'GET') { res.setHeader('Content-Disposition', 'attachment; filename="project.json"'); return json(res, project); }
      if (parts[3] === 'shots' && req.method === 'POST') {
        const draft = validateDraft(await jsonBody(req));
        assert(draft.prompt.trim(), 'Write a prompt before saving a shot.');
        project.shots.unshift({ ...draft, id: randomUUID(), createdAt: new Date().toISOString() });
        return json(res, await store.save(project));
      }
      if (parts[3] === 'assets') {
        if (parts.length === 4 && req.method === 'POST') {
          const asset = await store.addAsset(project, { name: url.searchParams.get('name'), mime: req.headers['content-type'], bytes: await body(req, 100 * 1024 * 1024) });
          return json(res, asset, 201);
        }
        const asset = project.assets.find(a => a.id === parts[4]);
        assert(asset, 'Asset not found.', 404);
        if (parts[5] === 'file' && req.method === 'GET') return serveFile(req, res, store.assetPath(project, asset), asset.mime, url.searchParams.has('download') ? asset.name : null);
        if (req.method === 'PATCH') return json(res, await store.updateAsset(project, asset.id, await jsonBody(req)));
      }
      if (parts[3] === 'payload' && req.method === 'POST') {
        const payload = await createPayload(await jsonBody(req), project.assets, a => readFile(store.assetPath(project, a)));
        return json(res, payload);
      }
      if (parts[3] === 'jobs' && parts.length === 4 && req.method === 'POST') {
        const draft = validateDraft(await jsonBody(req));
        const payload = await createPayload(draft, project.assets, a => readFile(store.assetPath(project, a)));
        const job = { id: randomUUID(), status: 'submitting', draft, createdAt: new Date().toISOString() };
        assert(apiKey, 'Connect BytePlus before generating.', 503);
        project.jobs.unshift(job);
        await store.save(project);
        try {
          const result = await provider('', payload);
          assert(typeof result.id === 'string' && result.id, 'BytePlus did not return a task ID.', 502);
          job.providerId = result.id; job.status = 'queued';
        } catch (error) { job.status = 'submission_unknown'; job.error = `${error.message} Check your BytePlus console before submitting again.`; }
        await store.save(project);
        return json(res, job, 201);
      }
      if (parts[3] === 'jobs' && parts[5] === 'refresh' && req.method === 'POST') {
        const job = project.jobs.find(j => j.id === parts[4]);
        assert(job?.providerId, 'Task not found.', 404);
        if (job.assetId || ['failed', 'cancelled', 'expired'].includes(job.status)) return json(res, job);
        const result = await provider('/' + encodeURIComponent(job.providerId));
        job.status = result.status;
        job.error = result.error?.message || '';
        if (result.status === 'succeeded' && result.content?.video_url) {
          try {
            const outputUrl = new URL(result.content.video_url);
            assert(outputUrl.protocol === 'https:', 'Invalid output URL.');
            const response = await fetchImpl(outputUrl, { signal: AbortSignal.timeout(120000) });
            assert(response.ok, 'Could not download the generated video.');
            assert(Number(response.headers.get('content-length') || 0) <= 100 * 1024 * 1024, 'Generated video exceeds the 100 MB import limit.');
            const chunks = []; let size = 0;
            for await (const chunk of response.body) { size += chunk.length; assert(size <= 100 * 1024 * 1024, 'Generated video exceeds the 100 MB import limit.'); chunks.push(chunk); }
            const asset = await store.addAsset(project, { name: (job.draft.title || 'Untitled take') + '.mp4', mime: 'video/mp4', bytes: Buffer.concat(chunks), tags: job.draft.tags, generation: { ...job.draft, providerId: job.providerId } });
            job.assetId = asset.id;
          } catch (error) { job.status = 'download_pending'; job.error = error.message; }
        }
        await store.save(project);
        return json(res, job);
      }
    }
    if (req.method === 'GET' && ['/', '/app.js', '/style.css'].includes(url.pathname)) {
      const file = path.join(here, 'public', url.pathname === '/' ? 'index.html' : url.pathname);
      return serveFile(req, res, file, mimeTypes[path.extname(file)]);
    }
    assert(false, 'Not found.', 404);
  }
  return http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' blob:; media-src 'self' blob:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'");
    try {
      const host = req.headers.host;
      const port = req.socket.localPort;
      assert([`127.0.0.1:${port}`, `localhost:${port}`].includes(host), 'Invalid host.', 403);
      if (!['GET', 'HEAD'].includes(req.method)) assert(req.headers.origin === `http://${host}`, 'Same-origin requests only.', 403);
      const url = new URL(req.url, `http://${host}`);
      if (req.method === 'GET') await route(req, res, url);
      else { const work = mutation.then(() => route(req, res, url)); mutation = work.catch(() => {}); await work; }
    } catch (error) {
      if (!res.headersSent) json(res, { error: error.status ? error.message : 'The operation failed. Check the server console.' }, error.status || 500);
      else res.end();
      if (!error.status) console.error(error);
    }
  });
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = createServer();
  server.on('error', error => {
    console.error(error.code === 'EADDRINUSE'
      ? `Damage requires ${DAMAGE_URL}, but the port is already occupied. Run npm run status. No other server was stopped and no alternate port was selected.`
      : `Damage could not start: ${error.message}`);
    process.exitCode = 1;
  });
  server.listen(DAMAGE_PORT, DAMAGE_HOST, () => console.log(`Damage · ${DAMAGE_URL}`));
  // Finish in-flight imports/generation requests before exiting. Closing idle
  // keep-alive connections allows a clean restart without touching other apps.
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => {
    server.close(() => { process.exitCode = 0; });
  });
}
