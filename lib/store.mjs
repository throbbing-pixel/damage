import { mkdir, readFile, writeFile, rename, readdir, copyFile, stat, rm } from 'node:fs/promises';
import path from 'node:path';
import { projectCheckpoint } from './project-checkpoint.mjs';
import { constants } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { assert, folders, defaultDraft, cleanTags } from './domain.mjs';

export class Store {
  constructor(root) { this.root = root; }
  dir(id) { assert(/^[a-f0-9-]{36}$/.test(id), 'Invalid project ID.'); return path.join(this.root, id); }
  assetPath(project, asset) { return path.join(this.dir(project.id), asset.folder, asset.file); }
  async list() {
    await mkdir(this.root, { recursive: true });
    const projects = [];
    for (const dir of await readdir(this.root, { withFileTypes: true })) {
      if (dir.isDirectory() && /^[a-f0-9-]{36}$/.test(dir.name)) projects.push(await this.get(dir.name));
    }
    return projects.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  async get(id) {
    try { return JSON.parse(await readFile(path.join(this.dir(id), 'project.json'), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') throw Object.assign(new Error('Project not found.'), { status: 404 }); throw error; }
  }
  async save(project) {
    project.updatedAt = new Date().toISOString();
    const dir = this.dir(project.id);
    await mkdir(dir, { recursive: true });
    const temporary = path.join(dir, 'project.json.tmp');
    await writeFile(temporary, JSON.stringify(project, null, 2));
    await rename(temporary, path.join(dir, 'project.json'));
    return project;
  }
  async create(name) {
    assert(typeof name === 'string' && name.trim() && name.length <= 100, 'Enter a project name (up to 100 characters).');
    const project = { id: randomUUID(), name: name.trim(), createdAt: new Date().toISOString(), assets: [], shots: [], jobs: [], draft: defaultDraft() };
    for (const folder of folders) await mkdir(path.join(this.dir(project.id), folder), { recursive: true });
    return this.save(project);
  }
  async checkpointCopy(source, input) {
    const copy = projectCheckpoint(source, input);
    const staging = path.join(this.root, '.checkpoint-' + copy.id);
    try {
      for (const folder of folders) await mkdir(path.join(staging, folder), { recursive: true });
      for (const asset of copy.assets) {
        const original = source.assets.find(a => a.id === asset.id);
        const target = path.join(staging, asset.folder, asset.file);
        await mkdir(path.dirname(target), { recursive:true });
        await copyFile(this.assetPath(source, original), target, constants.COPYFILE_EXCL);
      }
      copy.updatedAt = new Date().toISOString();
      await writeFile(path.join(staging, 'project.json'), JSON.stringify(copy, null, 2));
      await rename(staging, this.dir(copy.id));
      return copy;
    } catch (error) { await rm(staging, {recursive:true,force:true}); throw error; }
  }
  async addAsset(project, { name, mime, bytes, tags = [], ...extra }) {
    const extensions = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'video/mp4': '.mp4', 'video/webm': '.webm', 'audio/mpeg': '.mp3', 'audio/wav': '.wav' };
    assert(extensions[mime], 'Use PNG, JPEG, WebP, MP4, WebM, MP3, or WAV.');
    assert(typeof name === 'string' && name.trim() && name.length <= 200, 'Invalid asset name.');
    assert(bytes.length > 0 && bytes.length <= 100 * 1024 * 1024, 'Asset must be between 1 byte and 100 MB.');
    const id = randomUUID();
    const asset = { ...extra, id, name: name.trim(), mime, file: id + extensions[mime], size: bytes.length, tags: cleanTags(tags), folder: extra.generation ? 'generations' : 'inbox', createdAt: new Date().toISOString() };
    await mkdir(path.dirname(this.assetPath(project, asset)), { recursive: true });
    await writeFile(this.assetPath(project, asset), bytes);
    project.assets.push(asset);
    await this.save(project);
    return asset;
  }
  async migrateGenerationAssets(project) {
    const generatedIds = new Set((project.jobs || []).map(j => j.assetId).filter(Boolean));
    const assets = project.assets.filter(a => (a.generation || generatedIds.has(a.id)) && a.folder !== 'generations');
    if (!assets.length) return 0;
    const dir = this.dir(project.id);
    try { await copyFile(path.join(dir, 'project.json'), path.join(dir, 'project.before-generation-storage.json'), constants.COPYFILE_EXCL); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    await mkdir(path.join(dir, 'generations'), { recursive: true });
    for (const asset of assets) {
      const target = this.assetPath(project, { ...asset, folder: 'generations' });
      try { await rename(this.assetPath(project, asset), target); }
      catch (error) {
        // A previous migration may have moved the file before saving metadata.
        if (error.code !== 'ENOENT' || (await stat(target)).size !== asset.size) throw error;
      }
      asset.folder = 'generations';
    }
    await this.save(project);
    return assets.length;
  }
  async updateAsset(project, id, patch) {
    const asset = project.assets.find(a => a.id === id);
    assert(asset, 'Asset not found.', 404);
    if (patch.name !== undefined) assert(typeof patch.name === 'string' && patch.name.trim() && patch.name.length <= 200, 'Invalid asset name.');
    if (patch.hidden !== undefined) { assert(typeof patch.hidden === 'boolean', 'Invalid visibility.'); }
    const tags = patch.tags === undefined ? asset.tags : cleanTags(patch.tags);
    if (patch.folder !== undefined) {
      assert(folders.includes(patch.folder), 'Invalid folder.');
      if (patch.folder !== asset.folder) {
        await rename(this.assetPath(project, asset), this.assetPath(project, { ...asset, folder: patch.folder }));
        asset.folder = patch.folder;
      }
    }
    asset.name = patch.name?.trim() ?? asset.name;
    asset.tags = tags;
    if (patch.hidden !== undefined) asset.hidden = patch.hidden;
    await this.save(project);
    return asset;
  }
}
