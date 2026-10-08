import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../lib/store.mjs';
import { defaultDraft, createPayload, validateDraft } from '../lib/domain.mjs';
import { createServer } from '../server.mjs';
import http from 'node:http';
import { status, stop } from '../scripts/service.mjs';
import { DAMAGE_PORT, DAMAGE_INSTANCE, isDamage } from '../lib/identity.mjs';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9i0AAAAASUVORK5CYII=', 'base64');
async function fixture(t, options = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'video-prompting-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new Store(root);
  return { root, store, ...options };
}
test('projects isolate assets and preserve bytes through approve, archive and restore', async t => {
  const { store, root } = await fixture(t);
  const p = await store.create('Film A'), other = await store.create('Film B');
  assert.deepEqual((await readdir(store.dir(p.id))).sort(), ['approved', 'archived', 'inbox', 'project.json']);
  const asset = await store.addAsset(p, { name: 'frame.png', mime: 'image/png', bytes: png });
  await store.updateAsset(p, asset.id, { folder: 'approved', tags: ['#Hero', 'hero', ' Scene-01 '] });
  assert.deepEqual(asset.tags, ['hero', 'scene-01']);
  assert.deepEqual(await readFile(store.assetPath(p, asset)), png);
  await store.updateAsset(p, asset.id, { folder: 'archived' });
  assert.equal((await readdir(path.join(store.dir(p.id), 'approved'))).length, 0);
  await store.updateAsset(p, asset.id, { folder: 'approved' });
  const restored = await new Store(root).get(p.id);
  assert.equal(restored.assets[0].folder, 'approved');
  assert.equal((await store.get(other.id)).assets.length, 0);
  await assert.rejects(store.updateAsset(other, asset.id, { folder: 'archived' }), /not found/);
});
test('request maps references in order and blocks missing, archived, cross-project and oversized inputs', async () => {
  const asset = { id: 'one', name: 'Hero', folder: 'approved', mime: 'image/png', size: png.length };
  const draft = { ...defaultDraft(), prompt: 'Track @image1 walking.', references: ['one'] };
  const payload = await createPayload(draft, [asset], async () => png);
  assert.equal(payload.content[0].text, 'Track image 1 walking.');
  assert.equal(payload.content[1].role, 'reference_image');
  assert.match(payload.content[1].image_url.url, /^data:image\/png;base64,/);
  const firstFrame = await createPayload({ ...draft, model: 'seedance-1-5-pro-251215' }, [asset], async () => png);
  assert.equal(firstFrame.content[1].role, 'first_frame');
  await assert.rejects(createPayload(draft, [], async () => png), /approved images/);
  await assert.rejects(createPayload(draft, [{ ...asset, folder: 'archived' }], async () => png), /approved images/);
  await assert.rejects(createPayload(draft, [{ ...asset, size: 11 * 1024 * 1024 }], async () => png), /10 MB/);
  await assert.rejects(createPayload({ ...draft, prompt: 'Use @image2' }, [asset], async () => png), /@image2/);
  assert.throws(() => validateDraft({ ...draft, duration: 16 }), /Duration/);
  assert.throws(() => validateDraft({ ...draft, model: 'seedance-1-5-pro-251215', references: ['one', 'two'] }), /up to 1/);
  assert.throws(() => validateDraft({ ...draft, seed: 1.5 }), /Seed/);
});
async function serverFixture(t, options = {}) {
  const { root } = await fixture(t);
  const server = createServer({ dataDir: root, ...options });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const origin = `http://127.0.0.1:${server.address().port}`;
  async function request(url, method = 'GET', data, headers = {}) {
    return fetch(origin + url, { method, headers: { Origin: origin, ...(data ? { 'Content-Type': 'application/json' } : {}), ...headers }, ...(data ? { body: JSON.stringify(data) } : {}) });
  }
  return { root, origin, request };
}
test('HTTP project workflow, media streaming, persistent draft and same-origin protection', async t => {
  const { root, origin, request } = await serverFixture(t);
  const p = await (await request('/api/projects', 'POST', { name: 'Browser workflow' })).json();
  assert.equal((await request('/api/projects', 'POST', { name: 'No' }, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await request('/.env')).status, 404);
  const upload = await fetch(`${origin}/api/projects/${p.id}/assets?name=frame.png`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'image/png' }, body: png });
  assert.equal(upload.status, 201);
  const asset = await upload.json();
  const base = `/api/projects/${p.id}`;
  await request(`${base}/assets/${asset.id}`, 'PATCH', { folder: 'approved', tags: ['hero'] });
  const draft = { ...defaultDraft(), title: 'Opening', prompt: 'Follow @image1 into the garden.', references: [asset.id] };
  assert.equal((await request(base, 'PATCH', { draft })).status, 200);
  assert.equal((await request(`${base}/shots`, 'POST', draft)).status, 200);
  assert.equal((await new Store(root).get(p.id)).draft.prompt, draft.prompt);
  const full = await request(`${base}/assets/${asset.id}/file`);
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), png);
  const range = await request(`${base}/assets/${asset.id}/file`, 'GET', null, { Range: 'bytes=0-7' });
  assert.equal(range.status, 206); assert.deepEqual(Buffer.from(await range.arrayBuffer()), png.subarray(0, 8));
  assert.equal((await request(`${base}/assets/${asset.id}/file`, 'GET', null, { Range: 'bytes=999-' })).status, 416);
  assert.equal((await request(`${base}/payload`, 'POST', draft)).status, 200);
  assert.equal((await request(`${base}/jobs`, 'POST', draft)).status, 503);
  assert.equal((await new Store(root).get(p.id)).jobs.length, 0);
});
test('generation stores task and output locally, refresh is idempotent and carries provenance', async t => {
  let calls = 0, downloads = 0;
  const fakeFetch = async (url, options) => {
    if (String(url).startsWith('https://media.example/')) { downloads++; return new Response(Buffer.from('mock mp4')); }
    assert.equal(options.headers.Authorization, 'Bearer test-only-key');
    calls++;
    if (options.method === 'POST') { assert.equal(JSON.parse(options.body).generate_audio, true); return Response.json({ id: 'cgt-test' }); }
    return Response.json({ status: 'succeeded', content: { video_url: 'https://media.example/take.mp4' } });
  };
  const { request } = await serverFixture(t, { apiKey: 'test-only-key', fetchImpl: fakeFetch });
  const config = await (await request('/api/config')).json(); assert.equal(config.connected, true); assert.equal(JSON.stringify(config).includes('test-only-key'), false);
  const p = await (await request('/api/projects', 'POST', { name: 'Generation test' })).json(); const base = `/api/projects/${p.id}`;
  const job = await (await request(`${base}/jobs`, 'POST', { ...defaultDraft(), title: 'Take 01', prompt: 'A paper bird flies.', tags: ['bird'] })).json();
  assert.equal(job.status, 'queued');
  const result = await (await request(`${base}/jobs/${job.id}/refresh`, 'POST', {})).json();
  assert.equal(result.status, 'succeeded'); assert.ok(result.assetId);
  await request(`${base}/jobs/${job.id}/refresh`, 'POST', {});
  assert.equal(downloads, 1); assert.equal(calls, 2);
  const fresh = await (await request(base)).json(); assert.equal(fresh.assets.length, 1);
  assert.equal(fresh.assets[0].folder, 'inbox'); assert.equal(fresh.assets[0].generation.prompt, 'A paper bird flies.'); assert.deepEqual(fresh.assets[0].tags, ['bird']);
});
test('ambiguous submission is recorded without retrying a paid request', async t => {
  let attempts = 0;
  const { request } = await serverFixture(t, { apiKey: 'test', fetchImpl: async () => { attempts++; throw new Error('Connection interrupted'); } });
  const p = await (await request('/api/projects', 'POST', { name: 'Interrupted' })).json();
  const result = await (await request(`/api/projects/${p.id}/jobs`, 'POST', { ...defaultDraft(), prompt: 'A landscape.' })).json();
  assert.equal(result.status, 'submission_unknown'); assert.match(result.error, /Check your BytePlus console/); assert.equal(attempts, 1);
});

test('Damage is identifiable on a test port without sharing its fixed application port', async t => {
  const { origin, request } = await serverFixture(t);
  assert.equal(DAMAGE_PORT, 4180);
  assert.notEqual(new URL(origin).port, String(DAMAGE_PORT));
  const health = await (await request('/api/health')).json();
  assert.equal(health.app, 'damage');
  assert.equal(health.instance, DAMAGE_INSTANCE);
  assert.equal(isDamage(health), true);
  assert.deepEqual(await status(origin), { state: 'running', pid: process.pid });
  assert.equal(isDamage({ ...health, instance: 'another-checkout' }), false);
  assert.equal(isDamage({ ...health, pid: 0 }), false);
  assert.equal(isDamage({ app: 'outbreak', pid: process.pid }), false);
});

test('service refuses to stop another app or Damage checkout occupying a port', async t => {
  let app = 'outbreak';
  const other = http.createServer((req, res) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ app, instance: 'another-checkout', pid: process.pid })); });
  await new Promise((resolve, reject) => { other.once('error', reject); other.listen(0, '127.0.0.1', resolve); });
  const origin = `http://127.0.0.1:${other.address().port}`;
  t.after(() => new Promise(resolve => { other.closeAllConnections(); other.close(resolve); }));
  assert.deepEqual(await status(origin), { state: 'occupied' });
  await assert.rejects(stop(origin), /will not stop it or switch ports/);
  app = 'damage';
  await assert.rejects(stop(origin), /will not stop it or switch ports/);
  assert.equal((await fetch(origin)).status, 200);
});
