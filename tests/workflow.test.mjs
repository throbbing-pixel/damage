import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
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
test('hidden asset visibility persists without moving or changing media', async t => {
  const { store } = await fixture(t);
  const project = await store.create('Visibility');
  const asset = await store.addAsset(project, { name: 'frame.png', mime: 'image/png', bytes: png });
  const originalPath = store.assetPath(project, asset);
  await store.updateAsset(project, asset.id, { hidden: true });
  assert.equal((await store.get(project.id)).assets[0].hidden, true);
  assert.equal(store.assetPath(project, asset), originalPath);
  assert.deepEqual(await readFile(originalPath), png);
  await store.updateAsset(project, asset.id, { hidden: false });
  assert.equal((await store.get(project.id)).assets[0].hidden, false);
  await assert.rejects(store.updateAsset(project, asset.id, { hidden: 'yes' }), /visibility/);
});
test('request maps references in order and blocks missing, archived, cross-project and oversized inputs', async () => {
  const asset = { id: 'one', name: 'Hero', folder: 'approved', mime: 'image/png', size: png.length };
  const draft = { ...defaultDraft(), model: 'dreamina-seedance-2-0-260128', prompt: 'Track @image1 walking.', references: ['one'] };
  const { provider: _legacyProvider, ...legacyDraft } = draft;
  assert.equal(validateDraft(legacyDraft).provider, 'modelark');
  const payload = await createPayload(draft, [asset], async () => png);
  assert.equal(payload.content[0].text, 'Track @Image 1 walking.');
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
  const server = createServer({ dataDir: root, envFile: path.join(root, ".env"), ...options });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const origin = `http://127.0.0.1:${server.address().port}`;
  async function request(url, method = 'GET', data, headers = {}) {
    return fetch(origin + url, { method, headers: { Origin: origin, ...(data ? { 'Content-Type': 'application/json' } : {}), ...headers }, ...(data ? { body: JSON.stringify(data) } : {}) });
  }
  return { root, origin, request };
}
test('Real Human hiding is persistent and isolated to the project', async t => {
  const { request } = await serverFixture(t);
  const owner = await (await request('/api/projects', 'POST', { name: 'Owner' })).json();
  const other = await (await request('/api/projects', 'POST', { name: 'Other' })).json();
  const url = '/api/projects/' + owner.id;
  assert.equal((await request(url, 'PATCH', { hiddenHumanAssets: ['human-one', 'human-one'] })).status, 200);
  assert.deepEqual((await (await request(url)).json()).hiddenHumanAssets, ['human-one']);
  assert.equal((await (await request('/api/projects/' + other.id)).json()).hiddenHumanAssets, undefined);
  assert.equal((await request(url, 'PATCH', { hiddenHumanAssets: [null] })).status, 400);
  await request(url, 'PATCH', { hiddenHumanAssets: [] });
  assert.deepEqual((await (await request(url)).json()).hiddenHumanAssets, []);
});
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
  const config = await (await request('/api/config')).json();
  assert.equal(config.connected, true); assert.equal(JSON.stringify(config).includes('test-only-key'), false);
  assert.deepEqual(config.providers.map(provider => provider.id), ['modelark', 'higgsfield', 'runway']);
  assert.equal(config.providers[0].connected, true);
  const p = await (await request('/api/projects', 'POST', { name: 'Generation test' })).json(); const base = `/api/projects/${p.id}`;
  const job = await (await request(`${base}/jobs`, 'POST', { ...defaultDraft(), title: 'Take 01', prompt: 'A paper bird flies.', tags: ['bird'] })).json();
  assert.equal(job.status, 'queued');
  const result = await (await request(`${base}/jobs/${job.id}/refresh`, 'POST', {})).json();
  assert.equal(result.status, 'succeeded'); assert.ok(result.assetId);
  await request(`${base}/jobs/${job.id}/refresh`, 'POST', {});
  assert.equal(downloads, 1); assert.equal(calls, 2);
  const fresh = await (await request(base)).json(); assert.equal(fresh.assets.length, 1);
  assert.equal(fresh.assets[0].folder, 'generations'); assert.equal(fresh.assets[0].generation.prompt, 'A paper bird flies.'); assert.deepEqual(fresh.assets[0].tags, ['bird']);
  const download = await request(`${base}/assets/${result.assetId}/file?download`);
  assert.equal(download.headers.get('content-type'), 'video/mp4');
  assert.equal(download.headers.get('content-disposition'), "attachment; filename*=UTF-8''" + encodeURIComponent(fresh.assets[0].name));
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), Buffer.from('mock mp4'));
});
test('ambiguous submission is recorded without retrying a paid request', async t => {
  let attempts = 0;
  const { request } = await serverFixture(t, { apiKey: 'test', fetchImpl: async () => { attempts++; throw new Error('Connection interrupted'); } });
  const p = await (await request('/api/projects', 'POST', { name: 'Interrupted' })).json();
  const result = await (await request(`/api/projects/${p.id}/jobs`, 'POST', { ...defaultDraft(), prompt: 'A landscape.' })).json();
  assert.equal(result.status, 'submission_unknown'); assert.match(result.error, /Check the provider console/); assert.equal(attempts, 1);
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

test('credentials load from env, save without losing other settings, and update connection', async t => {
  const { root, request } = await serverFixture(t);
  await writeFile(path.join(root, '.env'), '# Keep this comment\nPORT=4180\nARK_API_KEY="existing-test-key"\n');
  const loaded = await (await request('/api/settings')).json();
  assert.equal(loaded.configured.ARK_API_KEY, true);
  assert.ok(!JSON.stringify(loaded).includes('existing-test-key'));
  assert.equal((await request('/api/settings', 'GET', null, { Origin: 'https://evil.example' })).status, 403);
  const values = { ARK_API_KEY: 'updated-test-key', BYTEPLUS_ACCESS_KEY: 'test-ak', BYTEPLUS_SECRET_KEY: 'test-sk', BYTEPLUS_PROJECT_NAME: 'default' };
  assert.equal((await request('/api/settings', 'POST', values)).status, 200);
  const source = await readFile(path.join(root, '.env'), 'utf8');
  assert.match(source, /# Keep this comment/); assert.match(source, /PORT=4180/);
  const loadedSettings = await (await request('/api/settings')).json();
  assert.equal(loadedSettings.BYTEPLUS_PROJECT_NAME, 'default');
  for (const key of ['ARK_API_KEY', 'BYTEPLUS_ACCESS_KEY', 'BYTEPLUS_SECRET_KEY']) {
    assert.equal(loadedSettings.configured[key], true);
    assert.ok(!Object.hasOwn(loadedSettings, key));
    assert.ok(!JSON.stringify(loadedSettings).includes(values[key]));
  }
  assert.equal((await request('/api/settings', 'POST', { DROPBOX_ACCESS_TOKEN: 'test-dropbox' })).status, 200);
  assert.match(await readFile(path.join(root, '.env'), 'utf8'), /ARK_API_KEY="updated-test-key"/);
  assert.equal((await (await request('/api/config')).json()).connected, true);
  assert.equal((await request('/api/settings', 'POST', { ...values, ARK_API_KEY: 'bad\nINJECTED=value' })).status, 400);
});

test('Real Human library signs requests and follows pagination', async () => {
  const { listHumanAssets } = await import('../lib/library.mjs');
  let calls = 0;
  const items = await listHumanAssets({ BYTEPLUS_ACCESS_KEY: 'test-ak', BYTEPLUS_SECRET_KEY: 'test-sk', BYTEPLUS_PROJECT_NAME: 'film' }, async (url, options) => {
    const body = JSON.parse(options.body);
    assert.equal(body.Filter.GroupType, 'LivenessFace'); assert.deepEqual(body.Filter.Statuses, ['Active']);
    assert.equal(body.ProjectName, 'film'); assert.match(options.headers.Authorization, /^HMAC-SHA256 Credential=test-ak\//);
    calls++;
    if (calls === 1) return Response.json({ Result: { Items: [{ Id: 'one' }], NextToken: 'next' } });
    assert.equal(body.NextToken, 'next'); return Response.json({ Result: { Items: [{ Id: 'two' }] } });
  });
  assert.deepEqual(items.map(a => a.Id), ['one', 'two']); assert.equal(calls, 2);
  await assert.rejects(listHumanAssets({}), /Access Key and Secret Key/);
});

test('Dropbox check uses a saved token and renews persistent access', async () => {
  const { checkDropbox } = await import('../lib/dropbox.mjs');
  let calls = 0;
  const result = await checkDropbox({ DROPBOX_APP_KEY: 'app', DROPBOX_APP_SECRET: 'secret', DROPBOX_REFRESH_TOKEN: 'refresh' }, async (url, options) => {
    calls++;
    if (url.endsWith('/oauth2/token')) { assert.equal(options.body.get('grant_type'), 'refresh_token'); return Response.json({ access_token: 'renewed' }); }
    assert.equal(options.headers.Authorization, 'Bearer renewed');
    return Response.json({ name: { display_name: 'Test account' } });
  });
  assert.deepEqual(result, { connected: true, name: 'Test account' }); assert.equal(calls, 2);
  await assert.rejects(checkDropbox({}), /access token/);
});

test('Dropbox offline authorization exchanges code and preserves provider credentials', async t => {
  const { root, request } = await serverFixture(t, { fetchImpl: async (url, options) => {
    assert.equal(url, 'https://api.dropboxapi.com/oauth2/token');
    assert.equal(options.body.get('grant_type'), 'authorization_code');
    assert.equal(options.body.get('code'), 'test-code');
    return Response.json({ access_token: 'access-test', refresh_token: 'refresh-test' });
  } });
  await writeFile(path.join(root, '.env'), 'ARK_API_KEY=keep-test\nDROPBOX_APP_KEY=app-test\nDROPBOX_APP_SECRET=secret-test\n');
  const auth = await (await request('/api/dropbox/authorize', 'POST', {})).json();
  assert.equal(new URL(auth.url).searchParams.get('token_access_type'), 'offline');
  assert.equal((await request('/api/dropbox/exchange', 'POST', { code: 'test-code' })).status, 200);
  const settings = await (await request('/api/settings')).json();
  for (const key of ['DROPBOX_APP_KEY','DROPBOX_APP_SECRET','DROPBOX_REFRESH_TOKEN','DROPBOX_ACCESS_TOKEN','ARK_API_KEY']) {
    assert.equal(settings.configured[key], true);
  }
  assert.doesNotMatch(JSON.stringify(settings), /refresh-test|access-test|app-test|secret-test|keep-test/);
  const file = await readFile(path.join(root,'.env'), 'utf8');
  assert.match(file, /DROPBOX_REFRESH_TOKEN="refresh-test"/);
  assert.match(file, /ARK_API_KEY=keep-test/);
});

test('entity snippets are scoped, versioned and pinned in saved shot payloads', async t => {
  const { request } = await serverFixture(t);
  const p = await (await request('/api/projects', 'POST', { name: 'Entity film' })).json();
  const other = await (await request('/api/projects', 'POST', { name: 'Other film' })).json();
  const base = `/api/projects/${p.id}`;
  const entity = await (await request('/api/entities', 'POST', { referenceId: 'runner', name: 'Runner', snippet: 'Purple jumper.', scope: 'project', projectId: p.id })).json();
  assert.equal(entity.version, 1);
  const draft = { ...defaultDraft(), prompt: '@runner walks.', entityRefs: [{ id: entity.id, version: 1 }] };
  assert.equal((await request(`${base}/shots`, 'POST', draft)).status, 200);
  const updated = await (await request(`/api/entities/${entity.id}`, 'POST', { referenceId: 'runner', name: 'Runner', snippet: 'Green coat.', scope: 'project', projectId: p.id })).json();
  assert.equal(updated.version, 2); assert.equal(updated.versions[0].snippet, 'Purple jumper.');
  const fresh = await (await request(base)).json();
  assert.equal(fresh.shots[0].entitySnapshots[0].version, 1);
  const oldPayload = await (await request(`${base}/payload`, 'POST', fresh.shots[0])).json();
  assert.equal(oldPayload.content[0].text, 'runner: Purple jumper.\n\nrunner walks.');
  const latestPayload = await (await request(`${base}/payload`, 'POST', { ...defaultDraft(), prompt: '@runner walks.' })).json();
  assert.match(latestPayload.content[0].text, /Green coat/);
  assert.equal((await request(`/api/projects/${other.id}/payload`, 'POST', draft)).status, 400);
  assert.equal((await request('/api/entities', 'POST', { referenceId: 'runner', name: 'Duplicate', snippet: 'Duplicate.', scope: 'general' })).status, 400);
  const general = await (await request('/api/entities', 'POST', { referenceId: 'garden', name: 'Garden', snippet: 'A lush garden.', scope: 'general' })).json();
  assert.equal((await request(`/api/projects/${other.id}/payload`, 'POST', { ...defaultDraft(), prompt: '@garden at dusk.', entityRefs: [{ id: general.id, version: 1 }] })).status, 200);
});

test('dirty reference roles commit only when used and preserve independent window versions', async t => {
  const { root, store } = await fixture(t);
  const { EntityStore } = await import('../lib/entities.mjs');
  const entities = new EntityStore(root), project = await store.create('Role test');
  const role = { referenceId: 'runner', name: 'Runner', snippet: 'Purple jumper.', scope: 'project', assetIds: [] };
  const dirty = validateDraft({ ...defaultDraft(), prompt: '@runner runs.', referenceRoles: [role], sections: [{ id: 'camera', title: 'CAMERA AND TIMELINE', text: 'Follow @runner.' }] });
  const preview = await entities.prepare(dirty, project);
  assert.equal((await entities.list()).length, 0);
  assert.match((await createPayload(preview, [], async () => png)).content[0].text, /REFERENCE ROLES\nrunner: Purple jumper\./);
  const first = await entities.prepare(preview, project, true);
  assert.equal(first.entityRefs[0].version, 1);
  const unchanged = await entities.prepare(await entities.prepare(first, project), project, true);
  assert.equal(unchanged.entityRefs[0].version, 1);
  const windowA = structuredClone(first), windowB = structuredClone(first);
  windowA.referenceRoles[0].snippet = 'Green jumper.';
  windowB.referenceRoles[0].snippet = 'Red jumper.';
  const second = await entities.prepare(await entities.prepare(windowA, project), project, true);
  const third = await entities.prepare(await entities.prepare(windowB, project), project, true);
  assert.equal(second.entityRefs[0].version, 2); assert.equal(third.entityRefs[0].version, 3);
  assert.equal(first.entitySnapshots[0].snippet, 'Purple jumper.');
  await entities.favorite(first.entityRefs[0].id, true);
  assert.equal((await entities.list())[0].versions.length, 3);
  assert.equal((await entities.list())[0].favorite, true);
  assert.equal((await entities.prepare(first, project, true)).entityRefs[0].version, 1);
});

test('preview and failed generation never publish dirty entities; concurrent shot saves retain both uses', async t => {
  const { request, origin } = await serverFixture(t, { apiKey: '' });
  const p = await (await request('/api/projects', 'POST', { name: 'Window isolation' })).json();
  const base = `/api/projects/${p.id}`;
  const role = { referenceId: 'runner', name: 'Runner', snippet: 'Purple jumper.', scope: 'project', assetIds: [] };
  const draft = { ...defaultDraft(), prompt: '@runner runs.', referenceRoles: [role] };
  assert.equal((await request(base + '/payload', 'POST', draft)).status, 200);
  assert.deepEqual(await (await request('/api/entities')).json(), []);
  assert.equal((await request(base + '/jobs', 'POST', draft)).status, 503);
  assert.deepEqual(await (await request('/api/entities')).json(), []);
  const results = await Promise.all(['Green coat.', 'Red coat.'].map(snippet => request(base + '/shots', 'POST', { ...draft, referenceRoles: [{ ...role, snippet }] })));
  assert.ok(results.every(r => r.status === 200));
  const saved = await (await request(base)).json();
  assert.equal(saved.shots.length, 2);
  assert.deepEqual(saved.shots.map(s => s.entitySnapshots[0].version).sort(), [1, 2]);
  const asset = await (await fetch(origin + base + '/assets?name=reference.png', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'image/png' }, body: png })).json();
  const assetDraft = { ...draft, references: [asset.id], referenceRoles: [{ ...role, snippet: `Use @[reference.png](${asset.id})`, assetIds: [asset.id] }] };
  assert.equal((await request(base + '/payload', 'POST', assetDraft)).status, 400);
  await request(base + '/assets/' + asset.id, 'PATCH', { folder: 'approved' });
  const payload = await (await request(base + '/payload', 'POST', assetDraft)).json();
  assert.match(payload.content[0].text, /@Image 1 \(reference.png\)/);
  assert.equal((await (await request('/api/entities')).json())[0].versions.length, 2);
});

test('asset aliases are prompt-local and renaming updates exact mentions across notebook cells', async () => {
  const { renameAlias, fingerprint } = await import('../public/prompt-state.mjs');
  const draft = { ...defaultDraft(), referenceMode: 'asset-aliases', assetAliases: [{ id: 'blue-guy', assetId: 'one' }], sections: [{ id: 'a', title: 'Subject @blue-guy', text: 'The subject is @blue-guy. Keep @blue-guy-extra and person@blue-guy unchanged.' }, { id: 'b', title: '', text: '@blue-guy moves.' }] };
  const renamed = renameAlias(draft, 'blue-guy', 'subject');
  assert.equal(renamed.sections[0].title, 'Subject @subject');
  assert.equal(renamed.sections[0].text, 'The subject is @subject. Keep @blue-guy-extra and person@blue-guy unchanged.');
  assert.equal(draft.assetAliases[0].id, 'blue-guy');
  assert.notEqual(fingerprint(draft), fingerprint(renamed));
  assert.throws(() => renameAlias(draft, 'blue-guy', 'bad id'), /lowercase/);
  assert.throws(() => renameAlias({ ...draft, assetAliases: [...draft.assetAliases, { id: 'subject', assetId: 'two' }] }, 'blue-guy', 'subject'), /already attached/);
  const clean = { ...draft, sections: [{ id: 'a', title: '', text: 'The subject is @blue-guy.' }] };
  const assets = ['one', 'two'].map(id => ({ id, name: id + '.png', folder: 'approved', mime: 'image/png', size: png.length }));
  const first = await createPayload(clean, assets, async asset => Buffer.from(asset.id));
  const swapped = { ...clean, assetAliases: [{ id: 'blue-guy', assetId: 'two' }] };
  const second = await createPayload(swapped, assets, async asset => Buffer.from(asset.id));
  assert.equal(first.content[0].text, 'The subject is @Image 1.');
  assert.equal(first.content[0].text, second.content[0].text);
  assert.notEqual(first.content[1].image_url.url, second.content[1].image_url.url);
  await assert.rejects(createPayload({ ...clean, sections: [{ id: 'a', title: '', text: 'Use @unbound.' }] }, assets, async () => png), /Attach an asset for @unbound/);
});

test('deleting a named prompt retains generation snapshots and other prompts', async t => {
  const { request, root } = await serverFixture(t);
  const project = await (await request('/api/projects', 'POST', { name: 'Prompt deletion' })).json();
  const base = '/api/projects/' + project.id;
  const first = await (await request(base + '/prompts', 'POST', { name: 'First' })).json();
  const second = await (await request(base + '/prompts', 'POST', { name: 'Second' })).json();
  const store = new Store(root), saved = await store.get(project.id);
  saved.jobs.push({ id: 'existing-generation', draft: { ...defaultDraft(), title: 'Original', promptId: first.id } });
  await store.save(saved);
  assert.equal((await request(base + '/prompts/' + first.id, 'DELETE')).status, 200);
  const result = await (await request(base)).json();
  assert.ok(result.prompts.find(p => p.id === first.id).deletedAt);
  assert.equal(result.prompts.find(p => p.id === second.id).deletedAt, undefined);
  assert.equal(result.jobs[0].draft.title, 'Original');
  assert.equal(result.jobs[0].draft.promptId, first.id);
});
test('named prompts keep separate mappings and generations capture immutable notebook snapshots', async t => {
  const { request, origin } = await serverFixture(t, { apiKey: 'test-key', fetchImpl: async () => new Response(JSON.stringify({ id: 'fake-task' }), { status: 200 }) });
  const module = await request('/prompt-state.mjs'); assert.equal(module.status, 200); assert.match(module.headers.get('content-type'), /javascript/);
  const p = await (await request('/api/projects', 'POST', { name: 'Notebook' })).json(), base = `/api/projects/${p.id}`;
  const first = await (await request(base + '/prompts', 'POST', { name: 'Opening scene' })).json();
  const second = await (await request(base + '/prompts', 'POST', { name: 'Closing scene' })).json();
  const assets = [];
  for (const name of ['blue.png', 'red.png']) {
    const asset = await (await fetch(origin + base + '/assets?name=' + name, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'image/png' }, body: png })).json();
    await request(base + '/assets/' + asset.id, 'PATCH', { folder: 'approved' }); assets.push(asset);
  }
  const draft = { ...defaultDraft(), title: first.name, promptId: first.id, referenceMode: 'asset-aliases', assetAliases: [{ id: 'blue-guy', assetId: assets[0].id }], sections: [{ id: 'one', title: '', text: 'The subject is @blue-guy.' }, { id: 'two', title: 'Camera', text: 'Track the subject.' }] };
  const job = await (await request(base + '/jobs', 'POST', draft)).json();
  assert.equal(job.draft.promptId, first.id); assert.equal(job.draft.assetAliases[0].assetId, assets[0].id);
  const next = { ...draft, promptId: second.id, title: second.name, assetAliases: [{ id: 'blue-guy', assetId: assets[1].id }], sections: [...draft.sections].reverse() };
  const other = await (await request(base + '/jobs', 'POST', next)).json();
  const saved = await (await request(base)).json();
  assert.equal(saved.jobs.find(j => j.id === job.id).draft.assetAliases[0].assetId, assets[0].id);
  assert.equal(other.draft.sections[0].title, 'Camera'); assert.equal(saved.prompts.length, 2);
  await request(base + '/prompts/' + first.id, 'PATCH', { name: 'Renamed opening' });
  assert.equal((await (await request(base)).json()).prompts[0].name, 'Renamed opening');
  assert.equal((await (await request(base)).json()).jobs.find(j => j.id === job.id).draft.title, 'Opening scene');
});

test('legacy history opens as notebook sections without treating entity names as asset aliases', async () => {
  const { notebookDraft } = await import('../public/prompt-state.mjs');
  const source = { ...defaultDraft(), prompt: '@runner follows @image1.', references: ['image-file'], entitySnapshots: [{ referenceId: 'runner', name: 'Runner', snippet: 'Purple jumper.' }] };
  const migrated = notebookDraft(source);
  assert.equal(migrated.referenceMode, 'asset-aliases');
  assert.equal(migrated.sections[0].title, 'Runner');
  assert.equal(migrated.sections[1].text, 'Runner follows @image1.');
  assert.deepEqual(migrated.assetAliases, [{ id: 'image1', assetId: 'image-file' }]);
  assert.equal(source.prompt, '@runner follows @image1.');
});

test('shared elements reuse local images across projects without changing existing generation mappings', async t => {
  const { request, origin } = await serverFixture(t, { apiKey: 'test', fetchImpl: async () => new Response(JSON.stringify({ id: 'fake-task' }), { status: 200 }) });
  const owner = await (await request('/api/projects', 'POST', { name: 'Source film' })).json();
  const destination = await (await request('/api/projects', 'POST', { name: 'Second film' })).json();
  const asset = await (await fetch(`${origin}/api/projects/${owner.id}/assets?name=character.png`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'image/png' }, body: png })).json();
  const value = { name: 'Blue guy', referenceId: 'blue-guy', group: 'characters', scope: 'shared', source: { type: 'local', projectId: owner.id, assetId: asset.id } };
  const element = await (await request('/api/elements', 'POST', value)).json(); assert.equal(element.scope, 'shared'); assert.equal(element.projectId, null);
  assert.equal((await request('/api/elements', 'POST', { ...value, scope: 'project', projectId: destination.id })).status, 400);
  const draft = { ...defaultDraft(), referenceMode: 'asset-aliases', assetAliases: [{ id: element.referenceId, assetId: asset.id, source: 'local', sourceProjectId: owner.id, elementId: element.id }], sections: [{ id: 'cell', title: '', text: 'The subject is @blue-guy.' }] };
  const base = `/api/projects/${destination.id}`;
  const payload = await (await request(base + '/payload', 'POST', draft)).json(); assert.match(payload.content[1].image_url.url, /^data:image\/png;base64,/);
  const job = await (await request(base + '/jobs', 'POST', draft)).json(); assert.equal(job.draft.assetAliases[0].sourceProjectId, owner.id);
  assert.equal((await request('/api/elements/' + element.id, 'PATCH', { ...value, referenceId: 'subject', group: 'objects' })).status, 200);
  const stored = await (await request(base)).json(); assert.equal(stored.jobs[0].draft.assetAliases[0].id, 'blue-guy');
  assert.equal((await (await request('/api/elements')).json())[0].group, 'objects');
});

test('Real Human elements submit authorized asset URIs and validate availability and media type', async t => {
  let active = true;
  const { request, root } = await serverFixture(t, { fetchImpl: async url => {
    assert.match(String(url), /Action=ListAssets/);
    return new Response(JSON.stringify({ Result: { Items: active ? [{ Id: 'asset-human', Name: 'Human image', AssetType: 'Image', Status: 'Active' }, { Id: 'asset-video', Name: 'Human movement', AssetType: 'Video', Status: 'Active' }] : [] } }), { status: 200 });
  } });
  await writeFile(path.join(root, '.env'), 'BYTEPLUS_ACCESS_KEY=test\nBYTEPLUS_SECRET_KEY=test\n');
  const p = await (await request('/api/projects', 'POST', { name: 'Human film' })).json();
  const element = await (await request('/api/elements', 'POST', { name: 'Runner', referenceId: 'runner-image', group: 'characters', scope: 'shared', source: { type: 'human', assetId: 'asset-human' } })).json();
  assert.equal(element.source.mediaType, 'Image');
  const draft = { ...defaultDraft(), referenceMode: 'asset-aliases', assetAliases: [{ id: 'runner-image', assetId: 'asset-human', source: 'human', mediaType: 'Image', elementId: element.id }, { id: 'movement', assetId: 'asset-video', source: 'human', mediaType: 'Video' }], sections: [{ id: 'cell', title: '', text: 'Use @runner-image with @movement.' }] };
  const base = `/api/projects/${p.id}`;
  const payload = await (await request(base + '/payload', 'POST', draft)).json();
  assert.equal(payload.content[0].text, 'Use @Image 1 with @Video 1.');
  assert.deepEqual(payload.content[1], { type: 'image_url', image_url: { url: 'asset://asset-human' }, role: 'reference_image' });
  assert.deepEqual(payload.content[2], { type: 'video_url', video_url: { url: 'asset://asset-video' }, role: 'reference_video' });
  active = false;
  assert.equal((await request(base + '/payload', 'POST', draft)).status, 400);
  assert.equal((await request('/api/elements', 'POST', { name: 'Inactive', referenceId: 'inactive', group: 'characters', scope: 'shared', source: { type: 'human', assetId: 'asset-human' } })).status, 400);
});

test('empty prompt elements remain valid drafts and require an asset before generation', async () => {
  const draft = { ...defaultDraft(), referenceMode: 'asset-aliases', sections: [{ id: 'section1', title: '', text: 'The subject is @element1.' }], assetAliases: [{ id: 'element1', assetId: '', source: 'local' }], references: [] };
  assert.equal(validateDraft(draft).assetAliases[0].id, 'element1');
  assert.deepEqual(validateDraft(draft).references, []);
  await assert.rejects(createPayload(draft, [], async () => png), /Assign an asset to each element/);
  const { renameAlias } = await import('../public/prompt-state.mjs');
  const renamed = renameAlias(draft, 'element1', 'blue-guy');
  assert.equal(renamed.sections[0].text, 'The subject is @blue-guy.');
  renamed.assetAliases[0].assetId = 'image1';
  const payload = await createPayload(renamed, [{ id: 'image1', mime: 'image/png', size: png.length }], async () => png);
  assert.equal(payload.content[1].type, 'image_url');
});

test('tray filenames produce unique prompt IDs and deletion protects exact mentions', async () => {
  const { elementIdFromFilename, removePromptElement } = await import('../public/prompt-state.mjs');
  assert.equal(elementIdFromFilename('Blue Guy.png', []), 'blue-guy');
  assert.equal(elementIdFromFilename('Blue Guy.png', [{ id: 'blue-guy' }]), 'blue-guy-2');
  assert.equal(elementIdFromFilename('123.png', []), 'element-123');
  const draft = { prompt: '', assetAliases: [{ id: 'blue-guy', assetId: 'image1' }], sections: [{ title: '', text: 'Use @blue-guy.' }] };
  assert.throws(() => removePromptElement(draft, 'blue-guy'), /used in this prompt/);
  assert.equal(draft.assetAliases.length, 1);
  draft.sections = [{ title: '@blue-guy', text: '' }];
  assert.throws(() => removePromptElement(draft, 'blue-guy'), /used in this prompt/);
  draft.sections = [{ title: '', text: 'Use @blue-guy-2 and blue-guy as plain text.' }];
  assert.equal(removePromptElement(draft, 'blue-guy').assetAliases.length, 0);
  assert.equal(draft.assetAliases.length, 1);
});

test('local video mappings stay in drafts and fail clearly before an unsupported generation', async () => {
  const draft = { ...defaultDraft(), referenceMode: 'asset-aliases', sections: [{ id: 'section1', title: '', text: 'Follow @running.' }], assetAliases: [{ id: 'running', assetId: 'clip', source: 'local', mediaType: 'Video' }], references: ['clip'] };
  assert.equal(validateDraft(draft).assetAliases[0].mediaType, 'Video');
  await assert.rejects(createPayload(draft, [{ id: 'clip', mime: 'video/mp4', size: 100 }], async () => Buffer.alloc(100)), /Local video references need a hosted URL/);
});

test('pasted mentions create empty elements without changing existing bindings or matching emails', async () => {
  const { addMissingPasteElements } = await import('../public/prompt-state.mjs');
  const draft = { assetAliases: [{ id: 'runner', assetId: 'clip', source: 'local', mediaType: 'Video' }], sections: [{ id: 'cell', title: '', text: '' }] };
  const result = addMissingPasteElements(draft, 'Use @runner, @blue-guy and @street. Repeat @blue-guy. mail@example.com @@ignore @Invalid');
  assert.deepEqual(result.added, ['blue-guy', 'street', 'invalid']);
  assert.deepEqual(result.skipped, []);
  assert.deepEqual(result.draft.assetAliases[0], draft.assetAliases[0]);
  assert.equal(result.draft.assetAliases[1].assetId, '');
  assert.equal(draft.assetAliases.length, 1);
  assert.deepEqual(addMissingPasteElements(result.draft, '@street @runner').added, []);
  const full = { ...draft, assetAliases: Array.from({ length: 49 }, (_, i) => ({ id: 'element' + i, assetId: '' })) };
  const limited = addMissingPasteElements(full, '@last @overflow');
  assert.deepEqual(limited.added, ['last']);
  assert.deepEqual(limited.skipped, ['overflow']);
  assert.equal(limited.draft.assetAliases.length, 50);
});


test('pasted IDs normalize casing, numeric starts, accents and length while retaining mapped assets', async () => {
  const { addMissingPasteElements, aliasPattern } = await import('../public/prompt-state.mjs');
  const draft = { assetAliases: [{ id: 'runner', assetId: 'kept' }] };
  const long = 'A'.repeat(60);
  const result = addMissingPasteElements(draft, `@Runner @RUNNER @123 @Café @${long} @${long}B mail@example.com`);
  assert.equal(result.text, `@runner @runner @element-123 @cafe @${'a'.repeat(48)} @${'a'.repeat(46)}-2 mail@example.com`);
  assert.equal(result.draft.assetAliases[0].assetId, 'kept');
  assert.equal(result.added.length, 4);
  assert.ok(result.draft.assetAliases.every(a => aliasPattern.test(a.id)));
  assert.deepEqual(addMissingPasteElements(result.draft, `@${long} @${long}B`).added, []);
});


test('Seedance 2.5 supports 30 seconds, 1080p and separate multimodal limits', async () => {
  const draft = { ...defaultDraft(), model: 'dreamina-seedance-2-5-260628', duration: 30, resolution: '1080p', referenceMode: 'asset-aliases', sections: [{ id: 's', title: '', text: 'Follow @clip0.' }], assetAliases: Array.from({ length: 10 }, (_, i) => ({ id: 'clip' + i, assetId: 'asset' + i, source: 'human', mediaType: 'Video' })), references: [] };
  const assets = Array.from({ length: 11 }, (_, i) => ({ id: 'asset' + i, mime: 'video/mp4', size: 0, uri: 'asset://asset' + i }));
  const payload = await createPayload(draft, assets, async () => { throw new Error('Authorized assets should not be read locally.'); });
  assert.equal(payload.model, draft.model); assert.equal(payload.duration, 30); assert.equal(payload.resolution, '1080p');
  assert.equal(payload.content.filter(c => c.type === 'video_url').length, 10);
  const tooMany = { ...draft, assetAliases: [...draft.assetAliases, { id: 'clip10', assetId: 'asset10', source: 'human', mediaType: 'Video' }] };
  await assert.rejects(createPayload(tooMany, assets, async () => Buffer.alloc(0)), /up to 10 video/);
  assert.throws(() => validateDraft({ ...draft, duration: 31 }), /Duration/);
  assert.throws(() => validateDraft({ ...draft, model: 'dreamina-seedance-2-0-260128', duration: 30, resolution: '720p' }), /Duration/);
  assert.throws(() => validateDraft({ ...defaultDraft(), model: 'dreamina-seedance-2-0-fast-260128', resolution: '1080p' }), /resolution/);
});

test('generation hosts only selected local videos; hosting failure never submits a paid task', async t => {
  let uploads = 0, links = 0, submissions = 0, failUpload = false;
  const fakeFetch = async (url, options) => {
    if (url.endsWith('/files/upload')) {
      uploads++; assert.equal(options.body.toString(), 'local video');
      return Response.json({ id: 'id:video' }, { status: failUpload ? 403 : 200 });
    }
    if (url.endsWith('/get_temporary_link')) { links++; return Response.json({ link: 'https://media.example/hosted.mp4' }); }
    submissions++;
    const payload = JSON.parse(options.body);
    assert.equal(payload.content.find(c => c.type === 'video_url').video_url.url, 'https://media.example/hosted.mp4');
    assert.equal(payload.content[0].text, 'Follow @Video 1.');
    return Response.json({ id: 'task-hosted' });
  };
  const { root, origin, request } = await serverFixture(t, { apiKey: 'test', fetchImpl: fakeFetch });
  await writeFile(path.join(root, '.env'), 'DROPBOX_ACCESS_TOKEN=test\nDROPBOX_FOLDER=/DAMAGE\n');
  const p = await (await request('/api/projects', 'POST', { name: 'Video references' })).json();
  const upload = async name => (await fetch(`${origin}/api/projects/${p.id}/assets?name=${name}`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'video/mp4' }, body: 'local video' })).json();
  const asset = await upload('ref.mp4'); await upload('unused.mp4');
  const draft = { ...defaultDraft(), prompt: 'Follow @clip.', referenceMode: 'asset-aliases', assetAliases: [{ id: 'clip', assetId: asset.id }] };
  assert.equal((await request(`/api/projects/${p.id}/shots`, 'POST', draft)).status, 200);
  assert.equal(uploads, 0);
  assert.equal((await request(`/api/projects/${p.id}/jobs`, 'POST', { ...draft, prompt: '@missing' })).status, 400);
  assert.equal(uploads, 0);
  for (let i = 0; i < 2; i++) assert.equal((await request(`/api/projects/${p.id}/jobs`, 'POST', draft)).status, 201);
  assert.deepEqual([uploads, links, submissions], [1, 1, 2]);
  const other = await upload('other.mp4'); failUpload = true;
  assert.equal((await request(`/api/projects/${p.id}/jobs`, 'POST', { ...draft, assetAliases: [{ id: 'clip', assetId: other.id }] })).status, 502);
  assert.equal(submissions, 2);
  const persisted = await readFile(path.join(root, p.id, 'project.json'), 'utf8'); assert.equal(persisted.includes('media.example'), false);
});

test('Seedance native draft finalization reuses task ID, protects composer and prevents duplicate paid requests', async t => {
  const submissions = [];
  const { root, request } = await serverFixture(t, { apiKey: 'test', fetchImpl: async (url, options) => {
    if (options.method === 'POST') { submissions.push(JSON.parse(options.body)); return Response.json({ id: `provider-${submissions.length}` }); }
    return Response.json({ status: 'succeeded' });
  } });
  const p = await (await request('/api/projects', 'POST', { name: 'Native drafts' })).json(), base = `/api/projects/${p.id}`;
  const draft = { ...defaultDraft(), prompt: 'Follow a runner.', resolution: '480p', draftMode: true };
  assert.equal((await request(base + '/jobs', 'POST', { ...draft, resolution: '720p' })).status, 400);
  assert.equal((await request(base + '/jobs', 'POST', { ...draft, model: 'dreamina-seedance-2-0-260128' })).status, 400);
  const source = await (await request(base + '/jobs', 'POST', draft)).json();
  assert.equal(submissions[0].draft, true); assert.equal(submissions[0].resolution, '480p');
  assert.equal((await request(`${base}/jobs/${source.id}/finalize`, 'POST', {})).status, 400);
  await request(`${base}/jobs/${source.id}/refresh`, 'POST', {});
  const current = { ...defaultDraft(), prompt: 'An unrelated unsaved composition.' };
  await request(base, 'PATCH', { draft: current });
  const final = await (await request(`${base}/jobs/${source.id}/finalize`, 'POST', {})).json();
  assert.deepEqual(submissions[1], { model: draft.model, content: [{ type: 'draft_task', draft_task: { id: source.providerId } }], resolution: '1080p', output_format: 'mp4', watermark: false });
  assert.equal(final.sourceDraftJobId, source.id); assert.equal(final.draft.resolution, '1080p'); assert.equal(final.draft.draftMode, false); assert.equal(final.draft.prompt, draft.prompt);
  assert.equal((await (await request(base)).json()).draft.prompt, current.prompt);
  const repeated = await (await request(`${base}/jobs/${source.id}/finalize`, 'POST', {})).json();
  assert.equal(repeated.id, final.id); assert.equal(submissions.length, 2);
  const store = new Store(root), saved = await store.get(p.id);
  saved.jobs.find(j => j.id === source.id).createdAt = new Date(Date.now() - 8 * 86400000).toISOString(); await store.save(saved);
  assert.equal((await request(`${base}/jobs/${source.id}/finalize`, 'POST', {})).status, 400);
  assert.equal(submissions.length, 2);
});

test('native final submission ambiguity is stored and never retried automatically', async t => {
  let submissions = 0;
  const { request } = await serverFixture(t, { apiKey: 'test', fetchImpl: async (url, options) => {
    if (options.method !== 'POST') return Response.json({ status: 'succeeded' });
    if (++submissions === 1) return Response.json({ id: 'draft-provider' });
    throw new Error('Interrupted final submission');
  } });
  const p = await (await request('/api/projects', 'POST', { name: 'Interrupted final' })).json(), base = `/api/projects/${p.id}`;
  const source = await (await request(base + '/jobs', 'POST', { ...defaultDraft(), prompt: 'A runner', draftMode: true, resolution: '480p' })).json();
  await request(`${base}/jobs/${source.id}/refresh`, 'POST', {});
  const final = await (await request(`${base}/jobs/${source.id}/finalize`, 'POST', {})).json();
  assert.equal(final.status, 'submission_unknown');
  await request(`${base}/jobs/${source.id}/finalize`, 'POST', {});
  assert.equal(submissions, 2);
});

test('batches submit concurrently while edits and other batches remain available; failures stay independent', async t => {
  const pending = [];
  const { request } = await serverFixture(t, { apiKey: 'test', fetchImpl: async (_url, options) => {
    assert.equal(options.method, 'POST');
    return new Promise(resolve => pending.push(resolve));
  } });
  const project = await (await request('/api/projects', 'POST', { name: 'Concurrent takes' })).json();
  const base = `/api/projects/${project.id}`;
  const draft = { ...defaultDraft(), prompt: 'First composition' };
  assert.equal((await request(base + '/job-batches', 'POST', { draft, count: 9 })).status, 400);
  const first = await (await request(base + '/job-batches', 'POST', { draft, count: 3 })).json();
  assert.equal(first.jobs.length, 3); assert.equal(pending.length, 3);
  assert.ok(first.jobs.every(job => job.status === 'submitting'));
  const second = await (await request(base + '/job-batches', 'POST', { draft: { ...draft, prompt: 'Second composition' }, count: 1 })).json();
  assert.equal(second.jobs.length, 1); assert.equal(pending.length, 4);
  await request(base, 'PATCH', { name: 'Edited while submitting', draft: { ...draft, prompt: 'Unsaved next take' } });
  pending.forEach((resolve, index) => resolve(index === 1 ? Response.json({ error: { message: 'Provider rejected this take' } }, { status: 400 }) : Response.json({ id: `batch-provider-${index}` })));
  let latest;
  for (let attempt = 0; attempt < 100; attempt++) {
    latest = await (await request(base)).json();
    if (latest.jobs.every(job => job.status !== 'submitting')) break;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.equal(latest.jobs.length, 4);
  assert.equal(latest.jobs.filter(job => job.status === 'queued').length, 3);
  assert.equal(latest.jobs.filter(job => job.status === 'failed').length, 1);
  assert.equal(latest.name, 'Edited while submitting');
  assert.equal(latest.draft.prompt, 'Unsaved next take');
  assert.equal(latest.jobs.find(job => job.id === first.jobs[0].id).draft.prompt, 'First composition');
  assert.equal(latest.jobs.find(job => job.id === second.jobs[0].id).draft.prompt, 'Second composition');
});

test('Higgsfield settings, local references, task polling and output import use the provider API', async t => {
  const submissions = [], uploads = [];
  const { request } = await serverFixture(t, { apiKey: '', fetchImpl: async (url, options = {}) => {
    url = String(url);
    if (url.startsWith('https://storage.example/')) { assert.equal(options.headers.Authorization, undefined); uploads.push(options.body); return new Response(''); }
    if (url === 'https://media.example/hf.mp4') return new Response('fixture video');
    assert.equal(options.headers.Authorization, 'Key fixture-hf');
    if (url.endsWith('/files/generate-upload-url')) return Response.json({ upload_url: 'https://storage.example/upload', public_url: 'https://media.example/reference.png', upload_headers: { 'Content-Type': 'image/png', 'x-amz-tagging': 'test' } });
    if (options.method === 'POST') { submissions.push({ url, body: JSON.parse(options.body) }); assert.ok(options.headers['Idempotency-Key']); return Response.json({ request_id: 'hf-task' }); }
    assert.ok(url.endsWith('/requests/hf-task/status'));
    return Response.json({ status: 'completed', video: { url: 'https://media.example/hf.mp4' } });
  } });
  await request('/api/settings', 'POST', { HF_API_KEY: 'fixture-hf' });
  const config = await (await request('/api/config')).json();
  assert.equal(config.providers.find(p => p.id === 'higgsfield').connected, true);
  assert.equal(JSON.stringify(config).includes('fixture-hf'), false);
  const p = await (await request('/api/projects', 'POST', { name: 'HF workflow' })).json(), base = `/api/projects/${p.id}`;
  const asset = await (await request(base + '/assets?name=reference.png', 'POST', png, { 'Content-Type': 'image/png' })).json();
  const draft = { ...defaultDraft(), provider: 'higgsfield', model: 'bytedance/seedance-2.5', prompt: 'Follow @hero', referenceMode: 'asset-aliases', assetAliases: [{ id: 'hero', assetId: asset.id }] };
  const response = await request(base + '/jobs', 'POST', draft); assert.equal(response.status, 201);
  const job = await response.json(); assert.equal(job.providerId, 'hf-task');
  assert.equal(submissions[0].url, 'https://api.higgsfield.ai/bytedance/seedance-2.5/reference-to-video');
  assert.deepEqual(submissions[0].body.image_urls, ['https://media.example/reference.png']);
  assert.equal(submissions[0].body.aspect_ratio, '16:9'); assert.equal(submissions[0].body.prompt, 'Follow @Image 1');
  assert.equal(submissions[0].body.seed, undefined); assert.equal(uploads.length, 1);
  const result = await (await request(`${base}/jobs/${job.id}/refresh`, 'POST', {})).json();
  assert.equal(result.status, 'succeeded'); assert.ok(result.assetId);
  const textJob = await (await request(base + '/jobs', 'POST', { ...draft, prompt: 'A city', assetAliases: [] })).json();
  assert.equal(textJob.status, 'queued'); assert.ok(submissions[1].url.endsWith('/text-to-video'));
  assert.equal((await request(base + '/jobs', 'POST', { ...draft, seed: 4 })).status, 400);
  assert.equal((await request(base + '/jobs', 'POST', { ...draft, draftMode: true, resolution: '480p' })).status, 400);
});

test('Higgsfield rejects provider-specific Real Human references before uploads and retains terminal failures', async t => {
  const { request } = await serverFixture(t, { higgsfieldKey: 'test', fetchImpl: async (_url, options) => {
    if (options.method === 'POST') return Response.json({ request_id: 'moderated-task' });
    return Response.json({ status: 'nsfw' });
  } });
  const p = await (await request('/api/projects', 'POST', { name: 'HF moderation' })).json(), base = `/api/projects/${p.id}`;
  const draft = { ...defaultDraft(), provider: 'higgsfield', model: 'bytedance/seedance-2.5', prompt: 'A city', referenceMode: 'asset-aliases', assetAliases: [] };
  const rejected = await request(base + '/jobs', 'POST', { ...draft, assetAliases: [{ id: 'person', assetId: 'private-human', source: 'human', mediaType: 'Image' }] });
  assert.equal(rejected.status, 400); assert.match((await rejected.json()).error, /Real Human/);
  const job = await (await request(base + '/jobs', 'POST', draft)).json();
  const result = await (await request(`${base}/jobs/${job.id}/refresh`, 'POST', {})).json();
  assert.equal(result.status, 'failed'); assert.match(result.error, /moderation/);
});

test('take favorites and watched state persist independently without changing generation provenance', async t => {
  const { request, root } = await serverFixture(t);
  const store = new Store(root);
  const p = await store.create('Take preferences');
  p.jobs = [{ id:'take', assetId:'output', status:'succeeded', draft:{...defaultDraft(),prompt:'Original prompt'} }];
  await store.save(p);
  const url = `/api/projects/${p.id}/jobs/take`;
  const favorite = await (await request(url, 'PATCH', { favorite:true })).json();
  assert.equal(favorite.favorite,true); assert.equal(favorite.watchedAt,undefined);
  const watched = await (await request(url,'PATCH',{watched:true})).json();
  assert.ok(watched.watchedAt); assert.equal(watched.favorite,true);
  await request(url,'PATCH',{favorite:false});
  const saved=(await store.get(p.id)).jobs[0];
  assert.equal(saved.favorite,false); assert.ok(saved.watchedAt); assert.equal(saved.draft.prompt,'Original prompt');
  assert.equal((await request(url,'PATCH',{status:'failed'})).status,400);
  assert.equal((await request(`/api/projects/${p.id}/jobs/missing`,'PATCH',{favorite:true})).status,404);
});

test('element libraries isolate project-owned elements and retain ownership through edits and copies', async t => {
  const { request } = await serverFixture(t);
  const a = await (await request('/api/projects','POST',{name:'A'})).json();
  const b = await (await request('/api/projects','POST',{name:'B'})).json();
  const element = await (await request('/api/element-library','POST',{projectId:a.id,name:'Actor',referenceId:'actor',snippet:'A performer',sections:[]})).json();
  assert.equal(element.projectId,a.id);
  const list = async id => (await request('/api/element-library?projectId='+id)).json();
  assert.deepEqual((await list(a.id)).map(e=>e.id),[element.id]); assert.deepEqual(await list(b.id),[]);
  await request('/api/element-library/'+element.id,'PATCH',{name:'Updated actor',projectId:b.id});
  const copy = await (await request('/api/element-library/'+element.id+'/copy','POST',{})).json();
  assert.equal(copy.projectId,a.id); assert.notEqual(copy.id,element.id);
  assert.equal((await list(a.id)).length,2); assert.equal((await list(b.id)).length,0);
});

test('legacy elements are scoped by their existing project media without changing version IDs', async t => {
  const { request, root } = await serverFixture(t);
  const store = new Store(root), library = new (await import('../lib/element-library.mjs')).ElementLibrary(root);
  const a=await store.create('Original'), b=await store.create('New');
  const element=await library.save({name:'Legacy actor',referenceId:'actor'},null,{name:'actor.png',mime:'image/png',bytes:png,source:{type:'local',projectId:a.id,assetId:'old'}});
  const items=await (await request('/api/element-library?projectId='+a.id)).json();
  assert.equal(items[0].id,element.id); assert.equal(items[0].versionId,element.versionId);
  assert.deepEqual(await (await request('/api/element-library?projectId='+b.id)).json(),[]);
});

test('empty projects refresh an empty Real Human tray without loading another project’s provider catalog', async t => {
  const { request } = await serverFixture(t, { fetchImpl: async () => { throw new Error('Unrelated catalog must not be loaded'); } });
  const p = await (await request('/api/projects','POST',{name:'New singers'})).json();
  const response = await request('/api/library?projectId='+p.id);
  assert.equal(response.status,200); assert.deepEqual(await response.json(),[]);
});

test('RH import adds validated account references only to the destination project and is idempotent', async t => {
  let active = true;
  const { request, root } = await serverFixture(t, { fetchImpl: async url => {
    assert.ok(String(url).includes('Action=ListAssets'));
    return Response.json({ Result: { Items: active ? [{ Id:'rh-one',Name:'Singer',AssetType:'Image',Status:'Active' },{ Id:'rh-two',Name:'Duet',AssetType:'Video',Status:'Active' }] : [] } });
  } });
  await request('/api/settings','POST',{BYTEPLUS_ACCESS_KEY:'fixture',BYTEPLUS_SECRET_KEY:'fixture'});
  const a=await (await request('/api/projects','POST',{name:'Singers'})).json();
  const b=await (await request('/api/projects','POST',{name:'Other'})).json();
  const url=`/api/projects/${a.id}/human-assets`;
  assert.equal((await request(url,'POST',{ids:['rh-one','missing']})).status,400);
  assert.deepEqual(await (await request('/api/library?projectId='+a.id)).json(),[]);
  assert.equal((await request(url,'POST',{ids:['rh-one','rh-two','rh-one']})).status,200);
  assert.deepEqual((await (await request('/api/library?projectId='+a.id)).json()).map(a=>a.id),['rh-one','rh-two']);
  assert.deepEqual(await (await request('/api/library?projectId='+b.id)).json(),[]);
  await request(url,'POST',{ids:['rh-one']});
  const saved=await new Store(root).get(a.id);
  assert.deepEqual(saved.humanAssetIds,['rh-one','rh-two']); assert.deepEqual(saved.assets,[]);
  active=false; assert.equal((await request(url,'POST',{ids:['rh-one']})).status,400);
});


test('reference aliases preserve at signs and use media-specific numbering in submitted text', async () => {
  const assets = [
    { id: 'voice', name: 'Voice', mime: 'audio/wav', uri: 'https://example.test/voice.wav', size: 100 },
    { id: 'face', name: 'Face', mime: 'image/png', uri: 'https://example.test/face.png', size: 100 },
    { id: 'pitch', name: 'Pitch', mime: 'audio/wav', uri: 'https://example.test/pitch.wav', size: 100 },
    { id: 'motion', name: 'Motion', mime: 'video/mp4', uri: 'https://example.test/motion.mp4', size: 100 },
  ];
  const draft = { ...defaultDraft(), model: 'dreamina-seedance-2-0-260128', referenceMode: 'asset-aliases',
    assetAliases: assets.map(a => ({ id: a.id, assetId: a.id })),
    sections: [{ id: 'roles', title: 'REFERENCE ROLES', text: '@voice supplies identity; @pitch supplies pitch. Follow @motion with @face. Repeat @pitch.' }] };
  const payload = await createPayload(draft, assets, async () => png);
  assert.equal(payload.content[0].text, 'REFERENCE ROLES\n@Audio 1 supplies identity; @Audio 2 supplies pitch. Follow @Video 1 with @Image 1. Repeat @Audio 2.');
});


test('prompt preview resolves variables and video mentions without hosting or creating generations', async t => {
  const { request } = await serverFixture(t);
  const project = await (await request('/api/projects','POST',{name:'Preview only'})).json();
  const base = `/api/projects/${project.id}`;
  const asset = await (await request(base + '/assets?name=motion.mp4','POST',png,{'Content-Type':'video/mp4'})).json();
  const draft = {...defaultDraft(),model:'dreamina-seedance-2-0-260128',referenceMode:'asset-aliases',assetAliases:[{id:'motion',assetId:asset.id}],prompt:'Follow @motion on {note}.',variables:[{name:'note',type:'text',value:'C4',required:true}]};
  const response = await request(base + '/prompt-preview','POST',draft);
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{prompt:'Follow @Video 1 on C4.'});
  assert.equal((await (await request(base)).json()).jobs.length,0);
});


test('asset library browser helper is served as JavaScript', async t => {
  const {request}=await serverFixture(t);
  const response=await request('/library-assets.mjs');
  assert.equal(response.status,200);
  assert.match(response.headers.get('content-type'),/javascript/);
  assert.match(await response.text(),/export function importedAssets/);
});

test('pitch leaderboard modules are served for browser inspection', async t => {
  const {request}=await serverFixture(t);
  for(const name of ['pitch-leaderboard.mjs','pitch-leaderboard-ui.mjs']) {
    const response=await request('/'+name);assert.equal(response.status,200);assert.match(response.headers.get('content-type'),/javascript/);
  }
});

test('agent variable edits preserve previous prompt state and reject stale inputs', async t=>{
 const {request}=await serverFixture(t);
 const p=await(await request('/api/projects','POST',{name:'Variable iteration'})).json(),base=`/api/projects/${p.id}`;
 const variables=[{name:'voice',type:'text',required:true,value:'Old voice',defaultValue:'Old voice'}];
 const template=await(await request(base+'/templates','POST',{name:'Voice',draft:{...defaultDraft(),prompt:'Sing with {voice}',variables},referenceInputs:[]})).json();
 const prompt=await(await request(base+'/prompts','POST',{name:'Singer',templateVersionId:template.id,values:{voice:'Old voice'}})).json();
 const changed=prompt.draft.variables.map(v=>({...v,value:'Steady voice'}));
 const response=await request(base+'/prompts/'+prompt.id,'PATCH',{variables:changed,expectedVariables:prompt.draft.variables});assert.equal(response.status,200);
 const saved=await(await request(base)).json();assert.equal(saved.prompts[0].draft.variables[0].value,'Steady voice');assert.equal(saved.promptRevisions[0].draft.variables[0].value,'Old voice');assert.equal(saved.jobs.length,0);
 assert.equal((await request(base+'/prompts/'+prompt.id,'PATCH',{variables:changed,expectedVariables:prompt.draft.variables})).status,409);
});

test('duplicate prompt copies dirty inputs and template ancestry without generation history',async t=>{
 const {request,root}=await serverFixture(t);const p=await(await request('/api/projects','POST',{name:'Copies'})).json(),base=`/api/projects/${p.id}`;
 const template=await(await request(base+'/templates','POST',{name:'Voice',draft:{...defaultDraft(),prompt:'Sing {note}',variables:[{name:'note',type:'text',required:true,value:'C4'}]},referenceInputs:[]})).json();
 const source=await(await request(base+'/prompts','POST',{name:'Singer',templateVersionId:template.id,values:{note:'C4'}})).json();
 const store=new Store(root),stored=await store.get(p.id);stored.jobs=[{id:'original-take',assetId:'original-video',status:'succeeded',draft:structuredClone(source.draft)}];await store.save(stored);
 const dirty={...source.draft,sections:[{id:'dirty',title:'Performance',text:'Unsaved edits'}]};
 const response=await request(base+'/prompts/'+source.id+'/duplicate','POST',{draft:dirty});assert.equal(response.status,201);const copy=await response.json();
 assert.notEqual(copy.id,source.id);assert.equal(copy.name,'Singer — copy');assert.equal(copy.draft.promptId,copy.id);assert.deepEqual(copy.draft.templateSource,source.draft.templateSource);assert.deepEqual(copy.draft.variables,source.draft.variables);assert.deepEqual(copy.draft.sections,dirty.sections);
 const second=await(await request(base+'/prompts/'+source.id+'/duplicate','POST',{})).json();assert.equal(second.name,'Singer — copy 2');
 const project=await(await request(base)).json();assert.deepEqual(project.prompts.find(p=>p.id===source.id),source);assert.deepEqual(project.jobs,stored.jobs);assert.equal(project.jobs.filter(j=>j.draft.promptId===copy.id).length,0);
 const blank=await(await request(base+'/prompts','POST',{name:'Blank'})).json();assert.equal((await request(base+'/prompts/'+blank.id+'/duplicate','POST',{})).status,201);
});
test('inspected take state persists without marking video watched or changing review',async t=>{
 const {request,root}=await serverFixture(t);const p=await(await request('/api/projects','POST',{name:'Inspection'})).json();
 const store=new Store(root);p.jobs=[{id:'failed',status:'failed',error:'Rejected',draft:defaultDraft(),overallReview:'fail'}];await store.save(p);
 const r=await request(`/api/projects/${p.id}/jobs/failed`,'PATCH',{inspected:true});assert.equal(r.status,200);
 const job=await r.json();assert(job.inspectedAt);assert.equal(job.inspectedState,JSON.stringify(['failed','','Rejected']));assert.equal(job.watchedAt,undefined);assert.equal(job.overallReview,'fail');
 assert.equal((await store.get(p.id)).jobs[0].inspectedState,job.inspectedState);
});

test('saved prompt variables and reference guides can change together with concurrency guards',async t=>{
 const {request}=await serverFixture(t);const p=await(await request('/api/projects','POST',{name:'Note swap'})).json(),base=`/api/projects/${p.id}`;
 const draft={...defaultDraft(),referenceMode:'asset-aliases',prompt:'Sing {note} using @pitch.',variables:[{name:'note',type:'text',required:true,value:'B4'}],assetAliases:[{id:'pitch',assetId:'old',source:'human',mediaType:'Audio'}]};
 const template=await(await request(base+'/templates','POST',{name:'Singer',draft,referenceInputs:[]})).json();
 const prompt=await(await request(base+'/prompts','POST',{name:'B4 — Luca',templateVersionId:template.id,values:{note:'B4'}})).json();
 const input={name:'A#4 — Luca',variables:prompt.draft.variables.map(v=>({...v,value:'A#4'})),expectedVariables:prompt.draft.variables,assetAliases:[{id:'pitch',assetId:'new',source:'human',mediaType:'Audio'}],expectedAssetAliases:prompt.draft.assetAliases};
 assert.equal((await request(base+'/prompts/'+prompt.id,'PATCH',{...input,expectedAssetAliases:[]})).status,409);
 const response=await request(base+'/prompts/'+prompt.id,'PATCH',input);assert.equal(response.status,200);const saved=await response.json();assert.equal(saved.draft.variables[0].value,'A#4');assert.equal(saved.draft.assetAliases[0].assetId,'new');assert.equal(saved.draft.title,'A#4 — Luca');assert.deepEqual(saved.draft.templateSource,prompt.draft.templateSource);
});

test('agent draft updates initialize named prompts and retain revisions without touching history or templates',async t=>{
 const {request,root}=await serverFixture(t);const p=await(await request('/api/projects','POST',{name:'Controlled test'})).json(),base=`/api/projects/${p.id}`;
 const prompt=await(await request(base+'/prompts','POST',{name:'Audio test'})).json();
 const draft={...defaultDraft(),title:'Wrong title',promptId:'00000000-0000-0000-0000-000000000000',referenceMode:'asset-aliases',sections:[{id:'test',title:'Performance',text:'Sing ah.'}],variables:[{name:'note',type:'text',required:true,value:'B4'}]};
 assert.equal((await request(base+'/prompts/'+prompt.id,'PATCH',{draft})).status,409);
 const initialized=await request(base+'/prompts/'+prompt.id,'PATCH',{draft,expectedDraft:null});assert.equal(initialized.status,200);const saved=await initialized.json();
 assert.equal(saved.draft.promptId,prompt.id);assert.equal(saved.draft.title,prompt.name);assert(saved.draftUpdatedAt);
 const store=new Store(root),stored=await store.get(p.id);stored.jobs=[{id:'take',status:'succeeded',draft:structuredClone(saved.draft)}];stored.templates=[{id:'template',draft:structuredClone(saved.draft)}];await store.save(stored);
 const changed={...saved.draft,sections:[{id:'test',title:'Performance',text:'Sing a sustained ah.'}]};
 assert.equal((await request(base+'/prompts/'+prompt.id,'PATCH',{draft:changed,expectedDraft:null})).status,409);
 assert.equal((await request(base+'/prompts/'+prompt.id,'PATCH',{draft:changed,expectedDraft:saved.draft,variables:[]})).status,400);
 assert.equal((await request(base+'/prompts/'+prompt.id,'PATCH',{draft:{...changed,duration:0},expectedDraft:saved.draft})).status,400);
 assert.equal((await request(base+'/prompts/'+prompt.id,'PATCH',{draft:changed,expectedDraft:saved.draft})).status,200);
 const updated=await store.get(p.id);assert.deepEqual(updated.jobs,stored.jobs);assert.deepEqual(updated.templates,stored.templates);assert.deepEqual(updated.promptRevisions[0].draft,saved.draft);assert.equal(updated.promptRevisions[0].reason,'draft-update');
 assert.equal((await request(base+'/prompts/'+prompt.id,'PATCH',{draft:changed,expectedDraft:saved.draft})).status,409);
 await request(base+'/prompts/'+prompt.id,'DELETE');assert.equal((await request(base+'/prompts/'+prompt.id,'PATCH',{draft:changed,expectedDraft:changed})).status,404);
});

test('generation hosts only selected local audio; hosting failure never submits a paid task', async t => {
  let uploads = 0, links = 0, submissions = 0, failUpload = false;
  const fakeFetch = async (url, options) => {
    if (url.endsWith('/files/upload')) {
      uploads++; assert.equal(options.body.toString(), 'local audio');
      return Response.json({ id: 'id:video' }, { status: failUpload ? 403 : 200 });
    }
    if (url.endsWith('/get_temporary_link')) { links++; return Response.json({ link: 'https://media.example/hosted.wav' }); }
    submissions++;
    const payload = JSON.parse(options.body);
    assert.equal(payload.content.find(c => c.type === 'audio_url').audio_url.url, 'https://media.example/hosted.wav');
    assert.equal(payload.content[0].text, 'Follow @Audio 1.');
    return Response.json({ id: 'task-hosted' });
  };
  const { root, origin, request } = await serverFixture(t, { apiKey: 'test', fetchImpl: fakeFetch });
  await writeFile(path.join(root, '.env'), 'DROPBOX_ACCESS_TOKEN=test\nDROPBOX_FOLDER=/DAMAGE\n');
  const p = await (await request('/api/projects', 'POST', { name: 'Audio references' })).json();
  const upload = async name => (await fetch(`${origin}/api/projects/${p.id}/assets?name=${name}`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'audio/wav' }, body: 'local audio' })).json();
  const asset = await upload('ref.wav'); await upload('unused.wav');
  const draft = { ...defaultDraft(), prompt: 'Follow @clip.', referenceMode: 'asset-aliases', assetAliases: [{ id: 'clip', assetId: asset.id }] };
  assert.equal((await request(`/api/projects/${p.id}/shots`, 'POST', draft)).status, 200);
  assert.equal((await request(`/api/projects/${p.id}/prompt-preview`, 'POST', draft)).status, 200);
  assert.equal(uploads, 0);
  assert.equal((await request(`/api/projects/${p.id}/jobs`, 'POST', { ...draft, prompt: '@missing' })).status, 400);
  assert.equal(uploads, 0);
  for (let i = 0; i < 2; i++) assert.equal((await request(`/api/projects/${p.id}/jobs`, 'POST', draft)).status, 201);
  assert.deepEqual([uploads, links, submissions], [1, 1, 2]);
  const other = await upload('other.wav'); failUpload = true;
  assert.equal((await request(`/api/projects/${p.id}/jobs`, 'POST', { ...draft, assetAliases: [{ id: 'clip', assetId: other.id }] })).status, 502);
  assert.equal(submissions, 2);
  const persisted = await readFile(path.join(root, p.id, 'project.json'), 'utf8'); assert.equal(persisted.includes('media.example'), false);
});

test('checkpoint copies restore historical prompts and independent media without changing their source', async t => {
  const {store}=await fixture(t),p=await store.create('Original choir');
  const asset=await store.addAsset(p,{name:'reference.png',mime:'image/png',bytes:png});
  const promptId=crypto.randomUUID();
  const old={...defaultDraft(),title:'Old',promptId,prompt:'Historical text',variables:[{name:'note',value:'C4'}],assetAliases:[{id:'face',assetId:asset.id,projectId:p.id}],references:[asset.id]};
  p.prompts=[{id:promptId,name:'C4 — Singer',createdAt:'2026-10-01T00:00:00Z',draft:{...old,prompt:'Changed'},archivedAt:'2026-11-01'}];
  p.jobs=[{id:'old-take',status:'succeeded',overallReview:'pass',createdAt:'2026-10-22T02:00:00Z',draft:old,retryPolicy:{maxRetries:3}},{id:'new-take',status:'failed',createdAt:'2026-10-27T00:00:00Z',draft:{...old,prompt:'Later'}}];
  await store.save(p);const before=structuredClone(await store.get(p.id));
  const copy=await store.checkpointCopy(p,{name:'Demo',cutoff:'2026-10-22T03:49:10.306Z',promptIds:[promptId]});
  assert.notEqual(copy.id,p.id);assert.equal(copy.prompts[0].draft.prompt,'Historical text');assert.equal(copy.prompts[0].archivedAt,undefined);
  assert.deepEqual(copy.jobs.map(j=>j.id),['old-take']);assert.equal(copy.jobs[0].retryPolicy.maxRetries,0);
  assert.equal(copy.prompts[0].draft.assetAliases[0].projectId,copy.id);assert.equal(copy.checkpointSource.projectId,p.id);
  assert.deepEqual(await readFile(store.assetPath(copy,copy.assets[0])),png);
  assert.deepEqual(await store.get(p.id),before);
  await writeFile(store.assetPath(copy,copy.assets[0]),'changed copy');assert.deepEqual(await readFile(store.assetPath(p,asset)),png);
  await assert.rejects(store.checkpointCopy(p,{name:'Bad',cutoff:'2026-10-22',promptIds:['other']}),/not in this project/);
});

test('project visibility can be hidden and restored without altering history', async t => {
  const {request}=await serverFixture(t);
  const p=await(await request('/api/projects','POST',{name:'Singers'})).json();
  assert.equal((await request('/api/projects/'+p.id,'PATCH',{hidden:'yes'})).status,400);
  const hidden=await(await request('/api/projects/'+p.id,'PATCH',{hidden:true})).json();assert.equal(hidden.hidden,true);assert.deepEqual(hidden.jobs,p.jobs);
  const restored=await(await request('/api/projects/'+p.id,'PATCH',{hidden:false})).json();assert.equal(restored.hidden,false);assert.equal(restored.name,p.name);
});

test('App settings tool catalog module and evaluator metadata are available',async t=>{
  const {request}=await serverFixture(t);
  const module=await request('/tools-ui.mjs');assert.equal(module.status,200);assert.match(await module.text(),/renderToolCatalog/);
  const catalog=await(await request('/api/evaluators')).json();const pitch=catalog.evaluators.find(e=>e.id==='pitch');assert.equal(pitch.implementation,'evaluators/pitch/analyze.py');assert.equal(pitch.configuration,'project-checklist');assert.equal(typeof pitch.setup.ready,'boolean');
});

test('registered tools run through the checklist lifecycle, save reports, and honor failure policy',async t=>{
 const {request,root}=await serverFixture(t),p=await(await request('/api/projects','POST',{name:'Tool checks'})).json(),store=new Store(root);
 const created=await request('/api/tools','POST',{name:'Test check',kind:'python',trusted:true,settings:{expected:'{note}'},script:'import sys,json\nx=json.load(sys.stdin)\nprint(json.dumps({"status":"fail","summary":"Expected "+x["settings"]["expected"],"details":{"checked":True}}))'});assert.equal(created.status,201);const tool=await created.json();
 const c={id:'custom',name:'Custom check',type:'binary',failOverallOnFail:true,evaluator:{id:tool.id,version:tool.version,automatic:false,settings:{}}};
 assert.equal((await request('/api/projects/'+p.id+'/review-checklist','PATCH',{criteria:[c]})).status,200);
 const latest=await store.get(p.id),asset=await store.addAsset(latest,{name:'take.mp4',mime:'video/mp4',bytes:Buffer.from('mock video'),generation:{}});
 latest.jobs=[{id:'custom-job',status:'succeeded',assetId:asset.id,createdAt:new Date().toISOString(),draft:{...defaultDraft(),variables:[{name:'note',value:'C4'}]},reviewCriteria:[c]}];await store.save(latest);
 const start=await request('/api/projects/'+p.id+'/jobs/custom-job/analyze-tool','POST',{criterionId:'custom'});assert.equal(start.status,202);const queued=await start.json();assert.equal(queued.evaluator,tool.id);
 let job;for(let n=0;n<100;n++){job=(await store.get(p.id)).jobs[0];if(job.pitchAnalyses?.[0]?.status==='fail')break;await new Promise(r=>setTimeout(r,20));}
 assert.equal(job.pitchAnalyses[0].status,'fail');assert.equal(job.pitchAnalyses[0].summary,'Expected C4');assert.equal(job.overallReview,'fail');
 const report=await(await request('/api/projects/'+p.id+'/jobs/custom-job/pitch-analyses/'+queued.id)).json();assert.equal(report.details.checked,true);assert.equal(report.evaluator,tool.id);
 const stored=await(await request('/api/tools/'+tool.id)).json();assert.equal(stored.token,undefined);assert.match(stored.script,/json/);
 const staticModule=await request('/tool-settings.mjs');assert.equal(staticModule.status,200);
});

test('provider credentials from the environment stay write-only and can be cleared independently', async t => {
  const { request, root } = await serverFixture(t, {
    runwayKey: 'env-runway', higgsfieldKey: 'env-hf', apiKey: 'env-ark'
  });
  const settings = async () => (await request('/api/settings')).json();
  const before = await settings();
  assert.deepEqual(Object.keys(before).sort(), ['BYTEPLUS_PROJECT_NAME', 'DROPBOX_FOLDER', 'configured']);
  assert.doesNotMatch(JSON.stringify(before), /env-/);
  for (const key of ['RUNWAYML_API_SECRET','ARK_API_KEY','HF_API_KEY']) assert.equal(before.configured[key], true);
  for (const invalid of [{ HF_API_KEY: '' }, { ARK_API_KEY: '  ' }, { unknown: null }, { DROPBOX_FOLDER: null }]) {
    assert.equal((await request('/api/settings','POST',invalid)).status, 400);
  }
  assert.deepEqual(await settings(), before);
  assert.equal((await request('/api/settings','POST',{ HF_API_KEY: null, DROPBOX_FOLDER: '/test' })).status, 200);
  const after = await settings();
  assert.deepEqual(after.configured, { ...before.configured, HF_API_KEY: false });
  assert.equal(after.DROPBOX_FOLDER, '/test');
  const file = await readFile(path.join(root,'.env'),'utf8');
  assert.doesNotMatch(file, /env-|RUNWAYML_API_SECRET|ARK_API_KEY/);
  assert.match(file, /HF_API_KEY=""/);
  await request('/api/settings','POST',{ ARK_API_KEY: null, RUNWAYML_API_SECRET: null });
  assert.equal((await (await request('/api/config')).json()).connected, false);
});

test('Dropbox refresh and check keep tokens private, clearing refresh falls back to saved access', async t => {
  const { request, root } = await serverFixture(t, { fetchImpl: async (url, opts) => {
    if (url.endsWith('/oauth2/token')) {
      assert.equal(opts.body.get('refresh_token'),'dummy-refresh');
      return Response.json({ access_token: 'dummy-new' });
    }
    assert.ok(['Bearer dummy-new','Bearer dummy-access'].includes(opts.headers.Authorization));
    return Response.json({ name: { display_name: opts.headers.Authorization.endsWith('new') ? 'renewed' : 'fallback' } });
  }});
  const post = (changes) => request('/api/settings','POST',changes);
  assert.equal((await post({ DROPBOX_ACCESS_TOKEN:'dummy-access', DROPBOX_REFRESH_TOKEN:'dummy-refresh',
    DROPBOX_APP_KEY:'dummy-id', DROPBOX_APP_SECRET:'dummy-secret' })).status, 200);
  const check = async () => (await request('/api/dropbox/check','POST',{})).json();
  assert.deepEqual(await check(), { connected:true, name:'renewed' });
  assert.equal((await post({ DROPBOX_REFRESH_TOKEN:null })).status, 200);
  assert.deepEqual(await check(), { connected:true, name:'fallback' });
  const status = await (await request('/api/settings')).json();
  assert.doesNotMatch(JSON.stringify(status),/dummy-/);
  assert.equal(status.configured.DROPBOX_REFRESH_TOKEN,false);
  assert.equal(status.configured.DROPBOX_ACCESS_TOKEN,true);
  assert.doesNotMatch(await readFile(path.join(root,'.env'),'utf8'),/dummy-refresh/);
});
