import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ElementLibrary } from '../lib/element-library.mjs';
import { Store } from '../lib/store.mjs';
import { defaultDraft } from '../lib/domain.mjs';
import { createServer } from '../server.mjs';
import { attachLibraryElement, renameAlias } from '../public/prompt-state.mjs';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9i0AAAAASUVORK5CYII=', 'base64');
const value = { name: 'Runner', referenceId: 'runner', snippet: '@runner supplies appearance.', sections: [{ title: 'PERFORMANCE', text: '@runner runs.' }] };
async function fixture(t) { const root = await mkdtemp(path.join(os.tmpdir(), 'damage-element-test-')); t.after(() => rm(root, { recursive: true, force: true })); return { root, library: new ElementLibrary(root) }; }
test('stable element IDs preserve previous config and media; copies take only the selected version with new IDs', async t => {
  const { library } = await fixture(t);
  const first = await library.save(value, null, { name: 'one.png', mime: 'image/png', bytes: png, source: { type: 'local' } });
  const second = await library.save({ ...value, name: 'Renamed', referenceId: 'subject' }, first.id, { name: 'two.png', mime: 'image/png', bytes: Buffer.from('different-media'), source: { type: 'local' } });
  assert.match(second.snippet, /@subject/); assert.match(second.sections[0].text, /@subject/);
  await assert.rejects(library.save({ hidden: true, baseVersionId: first.versionId }, first.id), /another window/);
  assert.equal(second.id, first.id); assert.notEqual(second.versionId, first.versionId); assert.notEqual(second.configId, first.configId); assert.notEqual(second.asset.id, first.asset.id);
  assert.deepEqual(await library.get(first.id, first.versionId), first);
  assert.deepEqual(await readFile((await library.assetPath(first.id, first.versionId)).file), png);
  assert.equal((await library.versions(first.id)).length, 2);
  const copy = await library.copy(first.id, first.versionId);
  for (const key of ['id', 'versionId', 'configId']) assert.notEqual(copy[key], first[key]);
  assert.notEqual(copy.asset.id, first.asset.id); assert.notEqual(copy.sections[0].id, first.sections[0].id);
  assert.equal(copy.version, 1); assert.equal((await library.versions(copy.id)).length, 1);
  assert.deepEqual(await readFile((await library.assetPath(copy.id, copy.versionId)).file), png);
  const currentCopy = await library.copy(first.id); assert.equal(currentCopy.referenceId, 'subject'); assert.equal((await library.versions(currentCopy.id)).length, 1);
  await assert.rejects(library.get('../escape'), /Invalid element/);
});
test('prompt aliases remain independent and attaching again updates snippets/sections without duplication or mutation', async t => {
  const { library } = await fixture(t), element = await library.save(value, null, { name: 'one.png', mime: 'image/png', bytes: png });
  const original = { ...defaultDraft(), referenceMode: 'asset-aliases', sections: [{ id: 'intro', title: 'CAMERA', text: 'Follow @subject.' }], assetAliases: [{ id: 'subject', assetId: '', source: 'local' }] };
  const attached = attachLibraryElement(original, element, 'subject');
  assert.equal(attached.assetAliases[0].id, 'subject'); assert.equal(attached.assetAliases[0].elementId, element.id);
  assert.match(attached.sections[0].text, /@subject supplies appearance/); assert.equal(attached.sections.at(-1).text, '@subject runs.');
  assert.equal(original.assetAliases[0].assetId, '');
  const again = attachLibraryElement(attached, element, 'subject'); assert.equal(again.sections.length, attached.sections.length); assert.equal(again.sections[0].text, attached.sections[0].text);
  const renamed = renameAlias(again, 'subject', 'person');
  assert.equal(renamed.assetAliases[0].elementId, element.id); assert.match(renamed.assetAliases[0].injectedSnippet, /@person/);
  const latest = await library.save({ ...value, name: 'New title', referenceId: 'character', snippet: '@character replaces appearance.', sections: [{ title: 'SOUND', text: '@character breathes.' }] }, element.id);
  const replaced = attachLibraryElement(renamed, latest, 'person');
  assert.equal(replaced.sections.length, again.sections.length); assert.doesNotMatch(replaced.sections[0].text, /supplies appearance/); assert.match(replaced.sections.at(-1).text, /@person breathes/);
  assert.equal(replaced.assetAliases[0].id, 'person');
  assert.throws(() => attachLibraryElement({ ...original, sections: Array.from({ length: 20 }, (_, i) => ({ id: String(i), title: '', text: '' })) }, element, 'subject'), /20-section/);
});
test('Dropbox backup retries retain local versions and publish the current config after archive assets', async t => {
  const { library } = await fixture(t), first = await library.save(value, null, { name: 'one.png', mime: 'image/png', bytes: png });
  const second = await library.save({ hidden: true }, first.id);
  const uploaded = new Map(), calls = []; let fail = true;
  const fetchMock = async (url, options) => {
    assert.match(url, /content.dropboxapi.com/); assert.equal(options.headers.Authorization, 'Bearer test');
    const remote = JSON.parse(options.headers['Dropbox-API-Arg']).path; calls.push(remote);
    if (fail) return new Response('denied', { status: 403 });
    uploaded.set(remote, Buffer.from(options.body)); return new Response('{}');
  };
  const settings = { DROPBOX_ACCESS_TOKEN: 'test', DROPBOX_FOLDER: '/Film' };
  assert.equal((await library.backup(first.id, settings, fetchMock)).state, 'pending');
  assert.equal((await library.get(first.id)).versionId, second.versionId);
  fail = false; assert.equal((await library.backup(first.id, settings, fetchMock)).state, 'synced');
  const prefix = `/Film/elements/${first.id}/`;
  assert.equal(calls.at(-1), prefix + 'config.json');
  assert.equal(JSON.parse(uploaded.get(prefix + 'config.json')).hidden, true);
  assert.deepEqual(uploaded.get(prefix + `archive/${first.versionId}/${first.asset.file}`), png);
  assert.equal(JSON.parse(uploaded.get(prefix + `archive/${first.versionId}/config.json`)).referenceId, 'runner');
  assert.doesNotMatch(await readFile(path.join(library.dir(first.id), 'config.json'), 'utf8'), /Bearer|DROPBOX_ACCESS_TOKEN/);
});
test('generation snapshots pin element config and bytes even after the original source and latest version change', async t => {
  const { root, library } = await fixture(t), store = new Store(root), owner = await store.create('Film');
  const asset = await store.addAsset(owner, { name: 'one.png', mime: 'image/png', bytes: png });
  const element = await library.save(value, null, { ...asset, bytes: png, source: { type: 'local', projectId: owner.id, assetId: asset.id } });
  const server = createServer({ dataDir: root, envFile: path.join(root, '.env'), apiKey: 'mock', fetchImpl: async () => new Response(JSON.stringify({ id: 'mock-generation' })) });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const request = async (route, method = 'GET', data) => { const r = await fetch(origin + route, { method, headers: { Origin: origin, 'Content-Type': 'application/json' }, ...(data ? { body: JSON.stringify(data) } : {}) }); const body = await r.json(); assert.equal(r.ok, true, JSON.stringify(body)); return body; };
  const draft = attachLibraryElement({ ...defaultDraft(), referenceMode: 'asset-aliases', sections: [], assetAliases: [{ id: 'generic-subject', assetId: '' }] }, element, 'generic-subject');
  const job = await request(`/api/projects/${owner.id}/jobs`, 'POST', draft);
  assert.equal(job.draft.elementSnapshots[0].versionId, element.versionId); assert.equal(job.draft.elementSnapshots[0].alias, 'generic-subject');
  await library.save({ ...value, referenceId: 'changed' }, element.id, { name: 'two.png', mime: 'image/png', bytes: Buffer.from('new') });
  await rm(store.assetPath(owner, asset));
  const payload = await request(`/api/projects/${owner.id}/payload`, 'POST', job.draft);
  assert.equal(payload.content[1].image_url.url, 'data:image/png;base64,' + png.toString('base64'));
  assert.match(payload.content[0].text, /image 1 supplies appearance/);
  const response = await fetch(`${origin}/api/element-library/${element.id}/asset?version=${element.versionId}`); assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);
  const stored = await request(`/api/projects/${owner.id}`); assert.equal(stored.jobs[0].draft.elementSnapshots[0].name, 'Runner');
  assert.deepEqual((await readdir(root)).filter(n => n === 'element-library'), ['element-library']);
});

test('Real Human element backups retain exact media while prompts use its authorized provider ID', async t => {
  const { root } = await fixture(t); let active = true; const uploads = [];
  await writeFile(path.join(root, '.env'), 'BYTEPLUS_ACCESS_KEY=test\nBYTEPLUS_SECRET_KEY=test\nDROPBOX_ACCESS_TOKEN=test\n');
  const fetchMock = async (url, options) => {
    if (String(url).includes('Action=ListAssets')) return new Response(JSON.stringify({ Result: { Items: active ? [{ Id: 'human-id', Name: 'Authorized person', AssetType: 'Image', Status: 'Active', URL: 'https://media.volces.com/person.png' }] : [] } }));
    if (String(url) === 'https://media.volces.com/person.png') return new Response(png, { headers: { 'content-type': 'image/png' } });
    if (String(url).includes('content.dropboxapi.com')) { uploads.push(Buffer.from(options.body)); return new Response('{}'); }
    throw new Error('Unexpected external request');
  };
  const server = createServer({ dataDir: root, envFile: path.join(root, '.env'), fetchImpl: fetchMock });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const request = (route, data) => fetch(origin + route, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  const p = await (await request('/api/projects', { name: 'Authorized film' })).json();
  const response = await request('/api/element-library', { ...value, source: { type: 'human', assetId: 'human-id' } }); assert.equal(response.status, 201);
  const e = await response.json(); assert.equal(e.backup.state, 'synced'); assert.notEqual(e.asset.id, 'human-id'); assert.equal(e.asset.source.assetId, 'human-id'); assert(uploads.some(bytes => bytes.equals(png)));
  const draft = attachLibraryElement({ ...defaultDraft(), referenceMode: 'asset-aliases', sections: [], assetAliases: [] }, e);
  const payload = await (await request(`/api/projects/${p.id}/payload`, draft)).json(); assert.equal(payload.content[1].image_url.url, 'asset://human-id');
  active = false; assert.equal((await request(`/api/projects/${p.id}/payload`, draft)).status, 400);
});
