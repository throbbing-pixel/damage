import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { assert } from './domain.mjs';
import { dropboxStorage } from './storage.mjs';

export const LINK_LIFETIME = 4 * 60 * 60 * 1000;
const refreshMargin = 10 * 60 * 1000;

// Runtime-only cache: never put credentials or temporary links in project manifests.
export class VideoHosting {
  constructor(root, fetchImpl = fetch, now = Date.now) {
    this.file = path.join(root, '.dropbox-video-links.json');
    this.fetch = fetchImpl; this.now = now; this.pending = Promise.resolve();
  }
  url(settings, projectId, asset, readBytes) {
    const task = this.pending.then(() => this.resolve(settings, projectId, asset, readBytes));
    this.pending = task.catch(() => {});
    return task;
  }
  async resolve(settings, projectId, asset, readBytes) {
    const extension = { 'video/mp4': 'mp4', 'audio/wav': 'wav', 'audio/mpeg': 'mp3' }[asset.mime];
    assert(extension, 'BytePlus local references must be MP4 video or WAV/MP3 audio.');
    const provider = settings?.put ? settings : dropboxStorage(settings,this.fetch);
    const {identity} = provider;
    const key = `${identity}:${projectId}:${asset.id}`;
    let cache = {};
    try { cache = JSON.parse(await readFile(this.file, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    let entry = cache[key];
    if (entry?.url && entry.expiresAt > this.now() + refreshMargin) return entry.url;
    const remotePath = `${projectId}/references/${asset.id}.${extension}`;
    const upload = async () => {
      const handle = await provider.put(remotePath,await readBytes(),asset.mime);
      entry = {path:handle};
      cache[key] = entry;
      await this.save(cache);
    };
    if (!entry?.path) await upload();
    let link = await provider.link(entry.path, LINK_LIFETIME/1000, this.now());
    if (!link) {
      await upload();
      link = await provider.link(entry.path, LINK_LIFETIME/1000, this.now());
    }
    assert(link?.url?.startsWith('https://'), 'Could not create a secure reference link.',502);
    cache[key] = {...entry,...link};
    await this.save(cache);
    return link.url;
  }
  async save(cache) {
    await mkdir(path.dirname(this.file), { recursive: true });
    await writeFile(this.file + '.tmp', JSON.stringify(cache), { mode: 0o600 });
    await rename(this.file + '.tmp', this.file);
  }
}
