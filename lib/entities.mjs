import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { assert } from './domain.mjs';

export class EntityStore {
  constructor(root) { this.root = root; this.file = path.join(root, 'entities.json'); this.queue = Promise.resolve(); }
  mutate(work) { const result = this.queue.catch(() => {}).then(work); this.queue = result; return result; }
  save(value, id) { return this.mutate(() => this.saveUnlocked(value, id)); }
  favorite(id, favorite) { return this.mutate(() => this.favoriteUnlocked(id, favorite)); }
  prepare(draft, project, commit = false) { return this.mutate(() => this.prepareUnlocked(draft, project, commit)); }
  async list() { try { return JSON.parse(await readFile(this.file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return []; throw e; } }
  async saveUnlocked(value, id) {
    const items = await this.list();
    const entity = id ? items.find(e => e.id === id) : { id: randomUUID(), versions: [] };
    assert(entity, 'Entity not found.', 404);
    assert(typeof value.referenceId === 'string' && /^[a-z][a-z0-9_-]{0,47}$/.test(value.referenceId) && !/^image\d+$/.test(value.referenceId), 'Use a lowercase entity ID starting with a letter, with letters, numbers, underscores or hyphens.');
    assert(typeof value.name === 'string' && value.name.trim() && value.name.length <= 100, 'Enter an entity name (up to 100 characters).');
    assert(typeof value.snippet === 'string' && value.snippet.trim() && value.snippet.length <= 5000, 'Enter a prompt snippet (up to 5,000 characters).');
    assert(value.scope === 'general' || value.scope === 'project', 'Choose a scope.');
    assert(value.scope !== 'project' || /^[a-f0-9-]{36}$/.test(value.projectId || ''), 'Choose a project for this entity.');
    const projectId = value.scope === 'project' ? value.projectId : null;
    assert(!items.some(e => e.id !== entity.id && e.referenceId === value.referenceId && (e.scope === 'general' || value.scope === 'general' || e.projectId === projectId)), 'That entity ID is already in use in this scope.');
    const version = { version: entity.versions.length + 1, referenceId: value.referenceId, name: value.name.trim(), snippet: value.snippet.trim(), scope: value.scope, projectId, assetIds: value.assetIds || [], assetProjectId: value.assetProjectId || null, createdAt: new Date().toISOString() };
    Object.assign(entity, version); entity.versions.push(version);
    if (!id) items.push(entity);
    await mkdir(this.root, { recursive: true });
    const temporary = this.file + '.tmp'; await writeFile(temporary, JSON.stringify(items, null, 2)); await rename(temporary, this.file);
    return entity;
  }
  async resolve(draft, projectId) {
    const entities = await this.list();
    const refs = [...(draft.entityRefs || [])];
    for (const match of [draft.prompt, ...(draft.sections || []).map(s => s.text)].join('\n').matchAll(/@([a-z][a-z0-9_-]*)\b/g)) {
      if (refs.some(r => entities.find(e => e.id === r.id)?.versions.find(v => v.version === r.version)?.referenceId === match[1])) continue;
      const entity = entities.find(e => e.referenceId === match[1] && (e.scope === 'general' || e.projectId === projectId));
      if (entity) refs.push({ id: entity.id, version: entity.version });
    }
    const snapshots = refs.map(ref => {
      const entity = entities.find(e => e.id === ref.id), version = entity?.versions.find(v => v.version === ref.version);
      assert(version && (version.scope === 'general' || version.projectId === projectId), 'An entity version is missing or belongs to another project.');
      return { id: entity.id, ...version };
    });
    assert(new Set(snapshots.map(e => e.referenceId)).size === snapshots.length, 'Use one version per entity ID in a prompt.');
    return { ...draft, entityRefs: refs, entitySnapshots: snapshots };
  }
  async favoriteUnlocked(id, favorite) {
    const items = await this.list(), entity = items.find(e => e.id === id);
    assert(entity && typeof favorite === 'boolean', 'Invalid favorite.'); entity.favorite = favorite;
    await writeFile(this.file + '.tmp', JSON.stringify(items, null, 2)); await rename(this.file + '.tmp', this.file); return entity;
  }
  async prepareUnlocked(draft, project, commit = false) {
    if (draft.referenceMode === 'asset-aliases') return { ...draft, entityRefs: [], entitySnapshots: [], referenceRoles: [] };
    if (!draft.referenceRoles?.length) return this.resolve(draft, project.id);
    const items = await this.list(), refs = [], snapshots = [], roles = [];
    const candidates = draft.referenceRoles.map(role => {
      assert(role.snippet.trim(), `Write a definition for @${role.referenceId}.`);
      const entity = role.entityId ? items.find(e => e.id === role.entityId) : items.find(e => e.referenceId === role.referenceId && (e.scope === 'general' || e.projectId === project.id));
      assert(!role.entityId || entity, 'Entity not found.');
      if (entity) assert(entity.scope === 'general' || entity.projectId === project.id, 'Entity belongs to another project.');
      assert(!items.some(e => e.id !== entity?.id && e.referenceId === role.referenceId && (e.scope === 'general' || role.scope === 'general' || e.projectId === project.id)), 'Entity ID already exists in another scope.');
      for (const id of role.assetIds) assert(project.assets.some(a => a.id === id && a.folder === 'approved' && a.mime.startsWith('image/')) && draft.references.includes(id), 'Role assets must be approved images attached to this prompt.');
      const value = { ...role, name: role.name.trim() || role.referenceId, projectId: role.scope === 'project' ? project.id : null, assetProjectId: role.assetIds.length ? project.id : null };
      const base = entity?.versions.find(v => v.version === role.version);
      const same = base && ['referenceId', 'name', 'snippet', 'scope', 'projectId'].every(k => base[k] === value[k]) && JSON.stringify(base.assetIds || []) === JSON.stringify(value.assetIds);
      return { entity, value, base, same };
    });
    for (const { entity, value, base, same } of candidates) {
      const saved = commit && !same ? await this.saveUnlocked(value, entity?.id) : entity;
      const version = commit ? (same ? base : saved.versions.at(-1)) : (same ? base : { ...value, version: null });
      if (commit) refs.push({ id: saved.id, version: version.version });
      snapshots.push({ ...version, id: saved?.id || null });
      roles.push({ ...value, entityId: saved?.id || null, version: version.version });
    }
    if (commit) {
      const updated = await this.list();
      for (const ref of refs) { const entity = updated.find(e => e.id === ref.id); entity.lastUsedVersion = ref.version; }
      await writeFile(this.file + '.tmp', JSON.stringify(updated, null, 2)); await rename(this.file + '.tmp', this.file);
    }
    return { ...draft, referenceRoles: roles, entityRefs: refs, entitySnapshots: snapshots };
  }
}
