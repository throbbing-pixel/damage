import { mkdir, readFile, writeFile, rename, readdir, copyFile } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import path from 'node:path';
import { assert } from './domain.mjs';
import { replaceAlias } from '../public/prompt-state.mjs';
import { dropboxToken } from './dropbox.mjs';

const uuid = /^[a-f0-9-]{36}$/;
const extensions = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'video/mp4': '.mp4', 'video/webm': '.webm', 'audio/mpeg': '.mp3', 'audio/wav': '.wav' };
export class ElementLibrary {
  constructor(root) { this.root = path.join(root, 'element-library'); this.writes = new Map(); }
  async locked(id, fn) {
    const prior = this.writes.get(id) || Promise.resolve();
    const pending = prior.catch(() => {}).then(fn); this.writes.set(id, pending);
    try { return await pending; } finally { if (this.writes.get(id) === pending) this.writes.delete(id); }
  }
  dir(id) { assert(uuid.test(id), 'Invalid element ID.'); return path.join(this.root, id); }
  async read(file) { try { return JSON.parse(await readFile(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') throw Object.assign(new Error('Element version not found.'), { status: 404 }); throw e; } }
  async write(file, value) { await mkdir(path.dirname(file), { recursive: true }); await writeFile(file + '.tmp', JSON.stringify(value, null, 2)); await rename(file + '.tmp', file); }
  async get(id, versionId) {
    const current = await this.read(path.join(this.dir(id), 'config.json'));
    if (!versionId || versionId === current.versionId) return current;
    assert(uuid.test(versionId), 'Invalid version ID.');
    return this.read(path.join(this.dir(id), 'archive', versionId, 'config.json'));
  }
  async list() {
    await mkdir(this.root, { recursive: true });
    const entries = await readdir(this.root, { withFileTypes: true });
    return Promise.all(entries.filter(e => e.isDirectory() && uuid.test(e.name)).map(async e => ({ ...await this.get(e.name), backup: await this.backupStatus(e.name) })));
  }
  async backupStatus(id) { try { return await this.read(path.join(this.dir(id), 'backup.json')); } catch (e) { if (e.status === 404) return { state: 'pending' }; throw e; } }
  async versions(id) {
    const current = await this.get(id); let entries = [];
    try { entries = await readdir(path.join(this.dir(id), 'archive')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    const old = await Promise.all(entries.filter(v => uuid.test(v) && v !== current.versionId).map(v => this.get(id, v)));
    return [current, ...old.sort((a, b) => b.version - a.version)];
  }
  async assetPath(id, versionId) {
    const current = await this.get(id), version = await this.get(id, versionId);
    assert(version.asset, 'This element has no asset.', 404);
    return { version, file: path.join(this.dir(id), current.versionId === version.versionId ? '' : 'archive/' + version.versionId, version.asset.file) };
  }
  async save(value, id, material) { return this.locked(id || randomUUID(), () => this.saveWorking(value, id, material)); }
  async saveWorking(value, id, material) {
    const previous = id ? await this.get(id) : null;
    assert(!previous || !value.baseVersionId || value.baseVersionId === previous.versionId, 'This element changed in another window. Reopen it before saving.', 409);
    assert(!previous || !value.baseConfigId || value.baseConfigId === previous.configId, 'This element changed in another window. Reopen it before saving.', 409);
    const projectId = previous?.projectId || value.projectId || null;
    assert(projectId === null || uuid.test(projectId), 'Invalid element project ID.');
    const working = previous?.dirty === true;
    const name = value.name ?? previous?.name, referenceId = value.referenceId ?? previous?.referenceId;
    assert(typeof name === 'string' && name.trim() && name.length <= 100, 'Enter an element title (up to 100 characters).');
    assert(typeof referenceId === 'string' && /^[a-z][a-z0-9_-]{0,47}$/.test(referenceId), 'Use a lowercase reference ID starting with a letter.');
    let snippet = value.snippet ?? previous?.snippet ?? '', sections = value.sections ?? previous?.sections ?? [];
    assert(typeof snippet === 'string' && snippet.length <= 5000, 'Reference snippet must be under 5,000 characters.');
    assert(Array.isArray(sections) && sections.length <= 19 && sections.every(s => typeof s.title === 'string' && s.title.length <= 80 && typeof s.text === 'string' && s.text.length <= 10000), 'Use up to 19 prompt sections with valid headings and text.');
    if (previous && previous.referenceId !== referenceId) {
      snippet = replaceAlias(snippet, previous.referenceId, referenceId);
      sections = sections.map(s => ({ ...s, title: replaceAlias(s.title, previous.referenceId, referenceId), text: replaceAlias(s.text, previous.referenceId, referenceId) }));
    }
    assert(value.hidden === undefined || typeof value.hidden === 'boolean', 'Invalid visibility.');
    if (previous && material === undefined && name.trim() === previous.name && referenceId === previous.referenceId && snippet === previous.snippet && JSON.stringify(sections) === JSON.stringify(previous.sections) && (value.hidden ?? previous.hidden) === previous.hidden) return previous;
    const element = { projectId, id: previous?.id || randomUUID(), configId: randomUUID(), versionId: working ? previous.versionId : randomUUID(), version: working ? previous.version : (previous?.version || 0) + 1, dirty: true, name: name.trim(), referenceId, snippet, sections: sections.map(s => ({ id: uuid.test(s.id || '') ? s.id : randomUUID(), title: s.title, text: s.text })), hidden: value.hidden ?? previous?.hidden ?? false, createdAt: previous?.createdAt || new Date().toISOString(), updatedAt: new Date().toISOString(), asset: previous?.asset || null };
    await mkdir(this.dir(element.id), { recursive: true });
    if (material === null) element.asset = null;
    else if (material) {
      assert(material.bytes.length > 0, 'The asset download was empty. Refresh the library and try again.');
      assert(material.bytes.length <= 100 * 1024 * 1024, 'Asset exceeds 100 MB.');
      assert(extensions[material.mime], 'Unsupported asset media format. Use PNG, JPEG, WebP, MP4, WebM, MP3, or WAV.');
      const assetId = randomUUID();
      element.asset = { id: assetId, file: assetId + extensions[material.mime], name: material.name, mime: material.mime, size: material.bytes.length, source: material.source };
      await writeFile(path.join(this.dir(element.id), element.asset.file), material.bytes);
    }
    if (previous && !working) {
      const archive = path.join(this.dir(id), 'archive', previous.versionId);
      await mkdir(archive, { recursive: true });
      if (previous.asset) await copyFile(path.join(this.dir(id), previous.asset.file), path.join(archive, previous.asset.file));
      await this.write(path.join(archive, 'config.json'), previous);
    }
    await this.write(path.join(this.dir(element.id), 'config.json'), element);
    await this.write(path.join(this.dir(element.id), 'backup.json'), { state: 'pending' });
    return element;
  }
  async checkpoint(id, versionId, configId) { return this.locked(id, () => this.freezeWorking(id, versionId, configId)); }
  async freezeWorking(id, versionId, configId) {
    const element = await this.get(id, versionId);
    assert(!configId || configId === element.configId, 'This element changed in another window. Drop it again.', 409);
    if (element.dirty !== true) return element;
    const frozen = { ...element, dirty: false, usedAt: new Date().toISOString() };
    const archive = path.join(this.dir(id), 'archive', element.versionId);
    await mkdir(archive, { recursive: true });
    if (element.asset) await copyFile((await this.assetPath(id, element.versionId)).file, path.join(archive, element.asset.file));
    await this.write(path.join(archive, 'config.json'), frozen);
    const current = await this.get(id);
    if (current.versionId === element.versionId) await this.write(path.join(this.dir(id), 'config.json'), frozen);
    await this.write(path.join(this.dir(id), 'backup.json'), { state: 'pending' });
    return frozen;
  }
  async copy(id, versionId) {
    const original = await this.get(id, versionId);
    const material = original.asset ? { ...original.asset, bytes: await readFile((await this.assetPath(id, original.versionId)).file) } : null;
    return this.save({ ...original, name: (original.name.slice(0, 94) + ' copy'), hidden: false, sections: original.sections.map(s => ({ ...s, id: randomUUID() })) }, null, material);
  }
  async snapshots(draft) {
    const snapshots = [];
    for (const alias of draft.assetAliases || []) {
      if (alias.source !== 'element') continue;
      const version = await this.checkpoint(alias.elementId, alias.elementVersionId, alias.elementConfigId);
      assert((version.asset?.id || '') === alias.assetId, 'The prompt element does not match its archived asset.');
      snapshots.push({ alias: alias.id, ...version });
    }
    return { ...draft, elementSnapshots: snapshots };
  }
  async backup(id, settings, fetchImpl = fetch, force = false) {
    try {
      const folder = (settings.DROPBOX_FOLDER || '/DAMAGE').replace(/\/+$/, '');
      assert(folder === '' || (folder.startsWith('/') && !folder.split('/').some(p => p === '..' || p === '.')), 'Set an absolute Dropbox folder.');
      const token = await dropboxToken(settings, fetchImpl);
      const versions = await this.versions(id);
      const cacheFile = path.join(this.dir(id), '.backup-uploads.json');
      let cache = {}; try { cache = await this.read(cacheFile); } catch (e) { if (e.status !== 404) throw e; }
      const identity = createHash('sha256').update(JSON.stringify([folder, settings.DROPBOX_APP_KEY, settings.DROPBOX_REFRESH_TOKEN || settings.DROPBOX_ACCESS_TOKEN])).digest('hex');
      const upload = async (relative, bytes) => {
        const key = identity + ':' + relative, digest = createHash('sha256').update(bytes).digest('hex');
        if (!force && relative !== 'config.json' && cache[key] === digest) return;
        const response = await fetchImpl('https://content.dropboxapi.com/2/files/upload', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/octet-stream', 'Dropbox-API-Arg': JSON.stringify({ path: `${folder}/elements/${id}/${relative}`, mode: 'overwrite', autorename: false, mute: true }) }, body: bytes, signal: AbortSignal.timeout(120000) });
        assert(response.ok, 'Dropbox backup failed. Check files.content.write permission and retry backup.', 502);
        cache[key] = digest; await this.write(cacheFile, cache);
      };
      // Assets and archives first; current config is the final remote commit marker.
      for (const [i, version] of versions.entries()) {
        const prefix = i === 0 ? '' : `archive/${version.versionId}/`;
        if (version.asset) await upload(prefix + version.asset.file, await readFile((await this.assetPath(id, version.versionId)).file));
        if (i !== 0) await upload(prefix + 'config.json', Buffer.from(JSON.stringify(version, null, 2)));
      }
      if (versions[0].dirty === false) {
        const v = versions[0], prefix = `archive/${v.versionId}/`;
        if (v.asset) await upload(prefix + v.asset.file, await readFile((await this.assetPath(id, v.versionId)).file));
        await upload(prefix + 'config.json', Buffer.from(JSON.stringify(v, null, 2)));
      }
      await upload('config.json', Buffer.from(JSON.stringify(versions[0], null, 2)));
      const status = { state: 'synced', versionId: versions[0].versionId, syncedAt: new Date().toISOString(), path: `${folder}/elements/${id}` };
      await this.write(path.join(this.dir(id), 'backup.json'), status); return status;
    } catch (e) { const status = { state: 'pending', error: e.message }; await this.write(path.join(this.dir(id), 'backup.json'), status); return status; }
  }
}
