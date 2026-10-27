import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { assert } from './domain.mjs';
import { dropboxToken } from './dropbox.mjs';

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
    const folder = (settings.DROPBOX_FOLDER || '/DAMAGE').replace(/\/+$/, '');
    assert(folder === '' || (folder.startsWith('/') && !folder.split('/').some(p => p === '..' || p === '.')), 'Set an absolute Dropbox folder in Settings.');
    const identity = createHash('sha256').update(JSON.stringify([settings.DROPBOX_APP_KEY, settings.DROPBOX_REFRESH_TOKEN || settings.DROPBOX_ACCESS_TOKEN, folder])).digest('hex');
    const key = `${identity}:${projectId}:${asset.id}`;
    let cache = {};
    try { cache = JSON.parse(await readFile(this.file, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    let entry = cache[key];
    if (entry?.url && entry.expiresAt > this.now() + refreshMargin) return entry.url;
    const token = await dropboxToken(settings, this.fetch);
    const remotePath = `${folder}/${projectId}/references/${asset.id}.${extension}`;
    const upload = async () => {
      const response = await this.fetch('https://content.dropboxapi.com/2/files/upload', {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/octet-stream',
          'Dropbox-API-Arg': JSON.stringify({ path: remotePath, mode: 'overwrite', autorename: false, mute: true }) },
        body: await readBytes(), signal: AbortSignal.timeout(120000),
      });
      assert(response.ok, 'Could not upload the reference to Dropbox. Check the configured folder and files.content.write permission.', 502);
      const metadata = await response.json();
      assert(metadata.id, 'Dropbox did not return an uploaded file ID.', 502);
      entry = { path: metadata.id };
      cache[key] = entry;
      await this.save(cache); // Preserve upload identity even if link creation fails.
    };
    if (!entry?.path) await upload();
    const temporaryLink = () => this.fetch('https://api.dropboxapi.com/2/files/get_temporary_link', {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: entry.path }), signal: AbortSignal.timeout(20000),
    });
    let issuedAt = this.now();
    let response = await temporaryLink();
    if (response.status === 409) {
      const error = await response.json();
      if (error.error?.['.tag'] === 'path' && error.error.path?.['.tag'] === 'not_found') {
        await upload(); issuedAt = this.now(); response = await temporaryLink();
      }
    }
    assert(response.ok, 'Could not create a Dropbox reference URL. Check files.content.read permission and reconnect Dropbox if needed.', 502);
    const result = await response.json();
    assert(typeof result.link === 'string' && result.link.startsWith('https://'), 'Dropbox did not return a secure reference URL.', 502);
    cache[key] = { ...entry, url: result.link, expiresAt: issuedAt + LINK_LIFETIME };
    await this.save(cache);
    return result.link;
  }
  async save(cache) {
    await mkdir(path.dirname(this.file), { recursive: true });
    await writeFile(this.file + '.tmp', JSON.stringify(cache), { mode: 0o600 });
    await rename(this.file + '.tmp', this.file);
  }
}
