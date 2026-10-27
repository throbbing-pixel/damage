import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ElementLibrary } from '../lib/element-library.mjs';
import { Store } from '../lib/store.mjs';
import { defaultDraft } from '../lib/domain.mjs';
import { createServer } from '../server.mjs';
import { attachLibraryElement, renameAlias, referenceIdAt, ownedElementPatch, syncOwnedElement, unlinkOwnedElement, migrateOwnedSections, reorderPromptSection, reorderPromptSections, toggleOwnedSection, toggleReferenceRoleLinks, composeNotebookSections, removeNotebookSection, promptReferenceStatus, hasPromptContent, recoverWindowDraft } from '../public/prompt-state.mjs';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9i0AAAAASUVORK5CYII=', 'base64');
const value = { name: 'Runner', referenceId: 'runner', snippet: '@runner supplies appearance.', sections: [{ title: 'PERFORMANCE', text: '@runner runs.' }] };
async function fixture(t) { const root = await mkdtemp(path.join(os.tmpdir(), 'damage-element-test-')); t.after(() => rm(root, { recursive: true, force: true })); return { root, library: new ElementLibrary(root) }; }
test('stable element IDs preserve previous config and media; copies take only the selected version with new IDs', async t => {
  const { library } = await fixture(t);
  let first = await library.save(value, null, { name: 'one.png', mime: 'image/png', bytes: png, source: { type: 'local' } });
  first = await library.checkpoint(first.id);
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
test('autosaves coalesce into one dirty version and only dirty uses create immutable archives', async t => {
  const { library } = await fixture(t);
  const first = await library.save(value, null, { name: 'one.png', mime: 'image/png', bytes: png });
  const changed = await library.save({ snippet: 'Working edit', baseConfigId: first.configId }, first.id);
  assert.equal(changed.versionId, first.versionId); assert.equal(changed.version, 1); assert.equal(changed.dirty, true);
  assert.equal((await library.versions(first.id)).length, 1);
  await assert.rejects(library.save({ name: 'Stale', baseConfigId: first.configId }, first.id), /another window/);
  const frozen = await library.checkpoint(first.id, changed.versionId, changed.configId);
  assert.equal(frozen.dirty, false);
  const archive = path.join(library.dir(first.id), 'archive', frozen.versionId, 'config.json');
  const archiveBytes = await readFile(archive, 'utf8');
  assert.deepEqual(await library.checkpoint(first.id), frozen);
  assert.equal(await readFile(archive, 'utf8'), archiveBytes);
  assert.deepEqual(await library.save({ name: frozen.name }, first.id), frozen);
  const next = await library.save({ snippet: 'Second working edit' }, first.id, { name: 'two.png', mime: 'image/png', bytes: Buffer.from('replacement') });
  assert.notEqual(next.versionId, frozen.versionId); assert.equal(next.version, 2);
  const again = await library.save({ snippet: 'Third working edit' }, first.id);
  assert.equal(again.versionId, next.versionId); assert.equal((await library.versions(first.id)).length, 2);
  assert.deepEqual(await library.get(first.id, frozen.versionId), frozen);
  assert.deepEqual(await readFile((await library.assetPath(first.id, frozen.versionId)).file), png);
  await library.checkpoint(first.id);
  assert.equal((await readdir(path.join(library.dir(first.id), 'archive'))).length, 2);
  await library.checkpoint(first.id);
  assert.equal((await readdir(path.join(library.dir(first.id), 'archive'))).length, 2);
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
test('asset-only replacement preserves prompt content and later prompt replacement maps incoming references to the existing alias', async t => {
  const { library } = await fixture(t);
  const first = await library.save(value, null, { name: 'one.png', mime: 'image/png', bytes: png });
  const incoming = await library.save({ ...value, name: 'Replacement', referenceId: 'blue-guy', snippet: '@blue-guy replaces appearance.', sections: [{ title: 'ACTION @blue-guy', text: '@blue-guy runs beside @blue-guy-extra.' }] }, null, { name: 'two.png', mime: 'image/png', bytes: png });
  const original = { ...defaultDraft(), sections: [{ id: 'camera', title: 'CAMERA', text: 'Follow @subject.' }], assetAliases: [{ id: 'subject', assetId: '' }] };
  const attached = attachLibraryElement(original, first, 'subject');
  const assetOnly = attachLibraryElement(attached, incoming, 'subject', { updatePrompts: false });
  assert.deepEqual(assetOnly.sections, attached.sections);
  assert.equal(assetOnly.assetAliases[0].injectedSnippet, attached.assetAliases[0].injectedSnippet);
  assert.equal(assetOnly.assetAliases[0].elementId, incoming.id);
  assert.equal(assetOnly.assetAliases[0].assetId, incoming.asset.id);
  assert.equal(assetOnly.assetAliases[0].id, 'subject');
  const combined = attachLibraryElement(attached, incoming);
  assert.deepEqual(combined.sections.filter(s => s.elementSectionKind === 'reference').map(s => s.text), ['@blue-guy replaces appearance.', '@subject supplies appearance.']);
  const full = attachLibraryElement(assetOnly, incoming, 'subject');
  assert.equal(full.sections.length, attached.sections.length);
  assert.match(full.sections[0].text, /@subject replaces appearance/);
  assert.doesNotMatch(full.sections[0].text, /supplies appearance/);
  assert.equal(full.sections.at(-1).title, 'ACTION @subject');
  assert.equal(full.sections.at(-1).text, '@subject runs beside @blue-guy-extra.');
  assert.equal(full.sections.find(s => s.id === 'camera').text, 'Follow @subject.');
  assert.match(attached.sections[0].text, /supplies appearance/);
});
test('an element UUID can only occupy one prompt reference, including renamed aliases and newer versions', async t => {
  const { library } = await fixture(t), element = await library.save(value, null, null);
  const empty = { ...defaultDraft(), sections: [], assetAliases: [] };
  const attached = renameAlias(attachLibraryElement(empty, element), 'runner', 'subject');
  const before = structuredClone(attached);
  assert.throws(() => attachLibraryElement(attached, element), /already attached/);
  const newer = await library.save({ name: 'Renamed element', referenceId: 'person' }, element.id);
  assert.throws(() => attachLibraryElement(attached, newer), /already attached/);
  const withEmptyTile = { ...attached, assetAliases: [...attached.assetAliases, { id: 'other', assetId: '' }] };
  assert.throws(() => attachLibraryElement(withEmptyTile, newer, 'other', { updatePrompts: false }), /already attached/);
  assert.deepEqual(attached, before);
  assert.equal(attachLibraryElement(attached, newer, 'subject').assetAliases.length, 1);
  const copy = await library.copy(element.id);
  assert.equal(attachLibraryElement(attached, copy).assetAliases.length, 2);
});
test('Dropbox backup retries retain local versions and publish the current config after archive assets', async t => {
  const { library } = await fixture(t), first = await library.save(value, null, { name: 'one.png', mime: 'image/png', bytes: png });
  await library.checkpoint(first.id);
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
test('replacing a working element asset serves fresh media without changing its version', async t => {
  const { root, library } = await fixture(t);
  const first = await library.save(value, null, { name: 'open.png', mime: 'image/png', bytes: png });
  const server = createServer({ dataDir: root, envFile: path.join(root, '.env'), apiKey: '' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const url = `${origin}/api/element-library/${first.id}/asset?version=${first.versionId}`;
  const initial = await fetch(url);
  assert.equal(initial.headers.get('cache-control'), 'no-store');
  assert.deepEqual(Buffer.from(await initial.arrayBuffer()), png);
  const replacement = Buffer.from('replacement-media');
  const changed = await library.save({ baseConfigId: first.configId }, first.id, { name: 'closed.png', mime: 'image/png', bytes: replacement });
  assert.equal(changed.versionId, first.versionId);
  assert.notEqual(changed.asset.id, first.asset.id);
  assert.equal((await library.get(first.id)).asset.id, changed.asset.id);
  const reopened = await fetch(url + '&asset=' + changed.asset.id);
  assert.equal(reopened.headers.get('cache-control'), 'no-store');
  assert.deepEqual(Buffer.from(await reopened.arrayBuffer()), replacement);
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
  assert.match(payload.content[0].text, /@Image 1 supplies appearance/);
  const response = await fetch(`${origin}/api/element-library/${element.id}/asset?version=${element.versionId}`); assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);
  const stored = await request(`/api/projects/${owner.id}`); assert.equal(stored.jobs[0].draft.elementSnapshots[0].name, 'Runner');
  assert.deepEqual((await readdir(root)).filter(n => n === 'element-library'), ['element-library']);
});

test('Real Human element backups retain exact media while prompts use its authorized provider ID', async t => {
  const { root } = await fixture(t); let active = true, mediaHeader = 'application/binary'; const uploads = [];
  await writeFile(path.join(root, '.env'), 'BYTEPLUS_ACCESS_KEY=test\nBYTEPLUS_SECRET_KEY=test\nDROPBOX_ACCESS_TOKEN=test\n');
  const fetchMock = async (url, options) => {
    if (String(url).includes('Action=ListAssets')) return new Response(JSON.stringify({ Result: { Items: active ? [{ Id: 'human-id', Name: 'Authorized person', AssetType: 'Image', Status: 'Active', URL: 'https://media.volces.com/person.png' }] : [] } }));
    if (String(url) === 'https://media.volces.com/person.png') return new Response(png, { headers: { 'content-type': mediaHeader } });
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
  assert.equal(e.asset.mime, 'image/png');
  mediaHeader = 'binary/octet-stream';
  const another = await (await request('/api/element-library', { ...value, source: { type: 'human', assetId: 'human-id' } })).json();
  assert.equal(another.asset.mime, 'image/png');
  const preview = await fetch(`${origin}/api/element-library/${another.id}/asset`);
  assert.equal(preview.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await preview.arrayBuffer()), png);
  const draft = attachLibraryElement({ ...defaultDraft(), referenceMode: 'asset-aliases', sections: [], assetAliases: [] }, e);
  const payload = await (await request(`/api/projects/${p.id}/payload`, draft)).json(); assert.equal(payload.content[1].image_url.url, 'asset://human-id');
  active = false; assert.equal((await request(`/api/projects/${p.id}/payload`, draft)).status, 400);
});

test('reference under the text cursor respects full IDs, punctuation and email boundaries', () => {
  const text = 'Follow @blue-guy, past @street-scene. Email ray@example.com.';
  for (const id of ['blue-guy', 'street-scene']) {
    const start = text.indexOf('@' + id);
    assert.equal(referenceIdAt(text, start), id);
    assert.equal(referenceIdAt(text, start + 3), id);
    assert.equal(referenceIdAt(text, start + id.length + 1), id);
    assert.equal(referenceIdAt(text, start + id.length + 2), null);
  }
  assert.equal(referenceIdAt(text, text.indexOf('@example') + 2), null);
  assert.equal(referenceIdAt(text, 0), null);
  assert.equal(referenceIdAt('@unknown-id', 6), 'unknown-id');
});

test('owned edits map local aliases to canonical element IDs and preserve frozen versions', async t => {
  const { library } = await fixture(t);
  const element = await library.save(value, null, { name: 'frame.png', mime: 'image/png', bytes: png });
  await library.checkpoint(element.id);
  const draft = { ...defaultDraft(), sections: [{ id: 'general', title: 'CAMERA', text: 'Follow @subject.' }], assetAliases: [{ id: 'subject', assetId: '' }] };
  const attached = attachLibraryElement(draft, element, 'subject');
  const alias = attached.assetAliases[0];
  attached.sections.find(s => s.elementSectionKind === 'reference').text = '@subject supplies a new costume.';
  attached.sections.find(s => s.elementSectionId).text = '@subject walks past @street-scene.';
  const saved = await library.save(ownedElementPatch(attached, alias, element), element.id);
  await assert.rejects(library.save(ownedElementPatch(attached, alias, element), element.id), /changed in another window/);
  assert.equal(saved.snippet, '@runner supplies a new costume.');
  assert.equal(saved.sections[0].text, '@runner walks past @street-scene.');
  assert.equal((await library.get(element.id, element.versionId)).snippet, element.snippet);
  const synced = syncOwnedElement(attached, saved, alias.bindingId);
  assert.equal(synced.sections.find(s => s.id === 'general').text, 'Follow @subject.');
  assert.equal(synced.sections.find(s => s.elementSectionId).text, '@subject walks past @street-scene.');
  assert.equal(synced.assetAliases[0].elementVersionId, saved.versionId);
  const unlinked = unlinkOwnedElement(synced, alias.bindingId);
  assert.equal(unlinked.assetAliases[0].elementLinked, false);
  assert.ok(unlinked.sections.filter(s => s.elementBindingId).every(s => s.elementLinked === false));
  assert.deepEqual(syncOwnedElement(unlinked, element, alias.bindingId), unlinked);
});
test('legacy references split conservatively, owned deletion and reordering retain stable identities', () => {
  const alias = { id: 'subject', source: 'element', bindingId: 'binding', injectedSnippet: '@subject supplies appearance.', referenceSectionId: 'roles' };
  const draft = { assetAliases: [alias], sections: [{ id: 'roles', title: 'REFERENCE ROLES', text: 'General notes.\n@subject supplies appearance.' }, { id: 'camera', title: 'CAMERA', text: '@subject runs.', elementBindingId: 'binding', elementSectionId: 'source-camera' }] };
  const migrated = migrateOwnedSections(draft);
  assert.equal(migrated.sections.find(s => s.id === 'roles').text, 'General notes.');
  assert.equal(migrated.sections.find(s => s.elementSectionKind === 'reference').text, alias.injectedSnippet);
  assert.deepEqual(migrateOwnedSections(migrated), migrated);
  const reordered = reorderPromptSection(migrated.sections, 'camera', 'roles', true);
  assert.deepEqual(reordered.map(s => s.id), [migrated.sections[0].id, 'roles', 'camera']);
  const changed = { ...draft, sections: [{ ...draft.sections[0], text: 'Manually rewritten reference notes.' }] };
  assert.equal(migrateOwnedSections(changed).sections.length, 1);
  const element = { referenceId: 'runner', versionId: 'version', configId: 'config', sections: [] };
  const removed = { ...migrated, sections: migrated.sections.filter(s => s.id !== 'camera') };
  assert.deepEqual(ownedElementPatch(removed, removed.assetAliases[0], element).sections, []);
});

test('generation checkpoints reject stale configs even when working version IDs match', async t => {
  const { library } = await fixture(t);
  const first = await library.save(value, null, { name: 'frame.png', mime: 'image/png', bytes: png });
  const draft = attachLibraryElement({ ...defaultDraft(), sections: [], assetAliases: [] }, first);
  const edited = await library.save({ baseVersionId: first.versionId, baseConfigId: first.configId, snippet: '@runner has changed.' }, first.id);
  assert.equal(edited.versionId, first.versionId);
  await assert.rejects(library.snapshots(draft), /changed in another window/);
  await library.checkpoint(first.id, edited.versionId, edited.configId);
  await assert.rejects(library.snapshots(draft), /changed in another window/);
  const synced = syncOwnedElement(draft, edited, draft.assetAliases[0].bindingId);
  assert.equal((await library.snapshots(synced)).elementSnapshots[0].snippet, '@runner has changed.');
});

test('individual link toggles retain ownership and protect unlinked element content', () => {
  const element = { id: 'element', configId: 'config', versionId: 'version', version: 1, referenceId: 'runner', name: 'Runner', snippet: '@runner supplies appearance.', sections: [{ id: 'action', title: 'ACTION', text: '@runner runs.' }] };
  const attached = attachLibraryElement({ assetAliases: [{ id: 'subject', assetId: '' }], sections: [] }, element, 'subject');
  const reference = attached.sections.find(s => s.elementSectionKind === 'reference');
  const unlinked = toggleOwnedSection(attached, reference.id, false);
  unlinked.sections.find(s => s.id === reference.id).text = '@subject supplies a prompt-only costume.';
  const alias = unlinked.assetAliases[0];
  assert.equal(alias.elementLinked, true);
  assert.equal(unlinked.sections[0].elementBindingId, alias.bindingId);
  assert.equal(ownedElementPatch(unlinked, alias, element).snippet, undefined);
  const changed = { ...element, snippet: '@runner supplies a source costume.', sections: [{ id: 'action', title: 'ACTION', text: '@runner walks.' }] };
  const synced = syncOwnedElement(unlinked, changed, alias.bindingId);
  assert.equal(synced.sections.find(s => s.id === reference.id).text, '@subject supplies a prompt-only costume.');
  assert.equal(synced.sections.find(s => s.elementSectionId === 'action').text, '@subject walks.');
  const relinked = toggleOwnedSection(synced, reference.id, true);
  assert.equal(ownedElementPatch(relinked, relinked.assetAliases[0], changed).snippet, '@runner supplies a prompt-only costume.');
  const action = synced.sections.find(s => s.elementSectionId === 'action');
  const actionDetached = toggleOwnedSection(synced, action.id, false);
  actionDetached.sections = actionDetached.sections.filter(s => s.id !== action.id);
  assert.deepEqual(ownedElementPatch(actionDetached, actionDetached.assetAliases[0], changed).sections, changed.sections);
});
test('reference items compile under one header without blank lines or repeated headers', () => {
  const sections = [{ id: 'intro', title: '', text: 'Make a film.' }, { id: 'one', title: 'REFERENCE ROLES', text: '@one supplies face.' }, { id: 'camera', title: 'CAMERA', text: 'Track @one.' }, { id: 'two', title: 'REFERENCE ROLES', text: '@two supplies clothes.', elementSectionKind: 'reference' }];
  assert.deepEqual(composeNotebookSections(sections), ['Make a film.', 'REFERENCE ROLES\n@one supplies face.\n@two supplies clothes.', 'CAMERA\nTrack @one.']);
  assert.deepEqual(composeNotebookSections([{ title: 'REFERENCE ROLES', text: '' }]), []);
});

test('reference group linking changes only owned reference snippets', () => {
  const element = { id: 'element', referenceId: 'runner', snippet: '@runner face.', sections: [{ id: 'action', title: 'ACTION', text: '@runner runs.' }] };
  let draft = attachLibraryElement({ assetAliases: [{ id: 'subject', assetId: '' }, { id: 'other', assetId: '' }], sections: [] }, element, 'subject');
  draft = attachLibraryElement(draft, { ...element, id: 'second' }, 'other');
  draft.sections.push({ id: 'free', title: 'REFERENCE ROLES', text: 'Independent role.' });
  const unlinked = toggleReferenceRoleLinks(draft, false);
  assert.equal(unlinked.sections.filter(s => s.elementSectionKind === 'reference').every(s => s.elementLinked === false), true);
  assert.equal(unlinked.sections.filter(s => s.elementSectionKind !== 'reference').every(s => s.elementLinked === undefined), true);
  assert.equal(unlinked.assetAliases.every(a => a.elementLinked && a.detachedReference), true);
  assert.equal(ownedElementPatch(unlinked, unlinked.assetAliases[0], element).snippet, undefined);
  const linked = toggleReferenceRoleLinks(unlinked, true);
  assert.equal(linked.assetAliases.every(a => a.detachedReference === false), true);
  assert.equal(linked.sections.find(s => s.id === 'free').elementLinked, undefined);
  assert.equal(draft.sections.every(s => s.elementLinked === undefined), true);
});

test('dragging a section group preserves member order and ownership', () => {
  const sections = [{ id: 'ref-a', elementBindingId: 'a' }, { id: 'camera' }, { id: 'ref-b', elementBindingId: 'b' }, { id: 'action' }];
  const moved = reorderPromptSections(sections, ['ref-b', 'ref-a'], 'action', true);
  assert.deepEqual(moved.map(s => s.id), ['camera', 'action', 'ref-a', 'ref-b']);
  assert.equal(moved[2], sections[0]);
  assert.deepEqual(reorderPromptSections(sections, ['ref-a', 'ref-b'], 'ref-a'), sections);
  assert.deepEqual(sections.map(s => s.id), ['ref-a', 'camera', 'ref-b', 'action']);
});


test('prompt-only removal preserves source sections through later sync; linked removal deletes source content', () => {
  const element = { id: 'element', referenceId: 'runner', snippet: '@runner face.', sections: [{ id: 'action', title: 'ACTION', text: '@runner runs.' }] };
  const draft = attachLibraryElement({ assetAliases: [{ id: 'subject', assetId: '' }], sections: [] }, element, 'subject');
  const action = draft.sections.find(s => s.elementSectionId === 'action');
  const promptOnly = removeNotebookSection(draft, action.id);
  assert.deepEqual(ownedElementPatch(promptOnly, promptOnly.assetAliases[0], element).sections, element.sections);
  assert.ok(!syncOwnedElement(promptOnly, element, promptOnly.assetAliases[0].bindingId).sections.some(s => s.elementSectionId === 'action'));
  const both = removeNotebookSection(draft, action.id, true);
  assert.deepEqual(ownedElementPatch(both, both.assetAliases[0], element).sections, []);
  const ref = draft.sections.find(s => s.elementSectionKind === 'reference');
  const promptReference = removeNotebookSection(draft, ref.id);
  assert.equal(ownedElementPatch(promptReference, promptReference.assetAliases[0], element).snippet, undefined);
  assert.ok(!syncOwnedElement(promptReference, element, promptReference.assetAliases[0].bindingId).sections.some(s => s.elementSectionKind === 'reference'));
  const bothReference = removeNotebookSection(draft, ref.id, true);
  assert.equal(ownedElementPatch(bothReference, bothReference.assetAliases[0], element).snippet, '');
  assert.equal(draft.sections.length, 2);
});


test('reference status distinguishes audio, elements, roles and current section contributions', () => {
  const draft = { sections: [{id:'role', elementBindingId:'binding', elementSectionKind:'reference', title:'REFERENCE ROLES',text:'@sound ambience.'}, {id:'section',elementBindingId:'binding',title:'SOUND',text:'Play @sound.'}, {id:'other',elementBindingId:'other',title:'CAMERA',text:'Track.'}] };
  const alias = {assetId:'audio',mediaType:'Audio',elementId:'element',bindingId:'binding'};
  assert.deepEqual(promptReferenceStatus(draft,alias), {media:'Audio',element:true,role:true,sections:1});
  assert.deepEqual(promptReferenceStatus(draft,{assetId:'image',mediaType:'Image'}), {media:'Image',element:false,role:false,sections:0});
  assert.deepEqual(promptReferenceStatus(draft,{}), {media:null,element:false,role:false,sections:0});
  draft.sections = draft.sections.filter(s => s.id !== 'section');
  draft.sections[0].text = '';
  assert.deepEqual(promptReferenceStatus(draft,alias), {media:'Audio',element:true,role:false,sections:0});
});


test('new windows recover populated prompt drafts without overwriting the original window', () => {
  const projectId='project', promptId='loin-runner';
  const old={id:'original',promptId,dirty:true,createdAt:'2026-10-09',draft:{sections:[{text:'A runner crosses the city.'}],assetAliases:[{assetId:'asset'}]}};
  const clean={...old,id:'clean',dirty:false,updatedAt:'2026-10-10',draft:{sections:[{text:'An older generated version.'}]}};
  const entries=[['damage-drafts:old:project',JSON.stringify([old,clean])],['damage-drafts:new:project',JSON.stringify([{...old,id:'current'}])],['damage-drafts:broken:project','bad json'],['damage-drafts:elsewhere:other',JSON.stringify([{...old,id:'wrong-project'}])]];
  const recovered=recoverWindowDraft(entries,projectId,promptId,'damage-drafts:new:project');
  assert.equal(recovered.id,'original');
  assert.equal(recovered.sourceKey,'damage-drafts:old:project');
  recovered.draft.sections[0].text='Edited recovered copy';
  assert.equal(JSON.parse(entries[0][1])[0].draft.sections[0].text,'A runner crosses the city.');
  assert.equal(recoverWindowDraft(entries,projectId,'missing','damage-drafts:new:project'),null);
  assert.equal(hasPromptContent({sections:[{text:'   '}],assetAliases:[]}),false);
  assert.equal(hasPromptContent({sections:[],assetAliases:[{elementId:'element'}]}),true);
});

test('prompt references retain Real Human provenance until explicitly updated', () => {
  const element = { id: 'human-element', referenceId: 'runner', versionId: 'v1', asset: { id: 'human-asset', name: 'runner.png', mime: 'image/png', source: { type: 'human' } }, snippet: '', sections: [] };
  const attached = attachLibraryElement({ assetAliases: [], sections: [] }, element);
  assert.equal(attached.assetAliases[0].elementAssetSource, 'human');
  const changed = { ...element, versionId: 'v2', asset: { ...element.asset, id: 'local-asset', source: { type: 'local' } } };
  const synced = syncOwnedElement(attached, changed, attached.assetAliases[0].bindingId);
  assert.equal(synced.assetAliases[0].elementAssetSource, 'local');
  assert.equal(attached.assetAliases[0].elementAssetSource, 'human');
});

test('text-only functional elements snapshot and compile without media; empty slots and media mentions remain guarded', async t => {
  const { library } = await fixture(t);
  const element = await library.save({ name: 'Camera', referenceId: 'camera', snippet: '', sections: [{ title: 'CAMERA', text: 'Locked camera.' }] });
  const draft = attachLibraryElement({ ...defaultDraft(), referenceMode: 'asset-aliases', prompt: '', sections: [], assetAliases: [] }, element);
  const frozen = await library.snapshots(draft);
  assert.equal(frozen.elementSnapshots.length, 1);
  assert.equal(frozen.references.length, 0);
  const { createPayload } = await import('../lib/domain.mjs');
  const payload = await createPayload(frozen, [], () => { throw new Error('No media should be read'); });
  assert.match(payload.content[0].text, /Locked camera/);
  await assert.rejects(createPayload({ ...frozen, sections: [{ ...frozen.sections[0], text: '@camera supplies framing.' }] }, [], () => {}), /text-only element/);
  await assert.rejects(createPayload({ ...frozen, assetAliases: [{ id: 'empty', source: 'local', assetId: '' }] }, [], () => {}), /Assign an asset/);
});
