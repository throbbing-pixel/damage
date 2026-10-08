import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { assert } from './domain.mjs';
export class ElementStore {
  constructor(root) { this.root = root; this.file = path.join(root, 'elements.json'); }
  async list() { try { return JSON.parse(await readFile(this.file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return []; throw e; } }
  async save(value, id) {
    const items = await this.list(), element = id ? items.find(e => e.id === id) : { id: randomUUID(), createdAt: new Date().toISOString() };
    assert(element, 'Element not found.', 404);
    assert(typeof value.name === 'string' && value.name.trim() && value.name.length <= 100, 'Enter an element name.');
    assert(typeof value.referenceId === 'string' && /^[a-z][a-z0-9_-]{0,47}$/.test(value.referenceId), 'Use a lowercase ID starting with a letter.');
    assert(['characters', 'objects', 'locations'].includes(value.group), 'Choose an element group.');
    assert(['project', 'shared'].includes(value.scope), 'Choose a scope.');
    const projectId = value.scope === 'shared' ? null : value.projectId;
    assert(!items.some(e => e.id !== element.id && e.referenceId === value.referenceId && (e.scope === 'shared' || value.scope === 'shared' || e.projectId === projectId)), 'That element ID already exists in this scope.');
    Object.assign(element, { name: value.name.trim(), referenceId: value.referenceId, group: value.group, scope: value.scope, projectId, source: value.source, updatedAt: new Date().toISOString() });
    if (!id) items.push(element);
    await mkdir(this.root, { recursive: true }); await writeFile(this.file + '.tmp', JSON.stringify(items, null, 2)); await rename(this.file + '.tmp', this.file); return element;
  }
}
