import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { assert } from './domain.mjs';

export class EntityStore {
  constructor(root) { this.root = root; this.file = path.join(root, 'entities.json'); }
  async list() { try { return JSON.parse(await readFile(this.file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return []; throw e; } }
  async save(value, id) {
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
    const version = { version: entity.versions.length + 1, referenceId: value.referenceId, name: value.name.trim(), snippet: value.snippet.trim(), scope: value.scope, projectId, createdAt: new Date().toISOString() };
    Object.assign(entity, version); entity.versions.push(version);
    if (!id) items.push(entity);
    await mkdir(this.root, { recursive: true });
    const temporary = this.file + '.tmp'; await writeFile(temporary, JSON.stringify(items, null, 2)); await rename(temporary, this.file);
    return entity;
  }
  async resolve(draft, projectId) {
    const entities = await this.list();
    const refs = [...(draft.entityRefs || [])];
    for (const match of draft.prompt.matchAll(/@([a-z][a-z0-9_-]*)\b/g)) {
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
}
