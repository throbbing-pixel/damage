import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { VideoHosting, LINK_LIFETIME } from '../lib/video-hosting.mjs';

const asset = { id: 'video-one', mime: 'video/mp4' };
const settings = { DROPBOX_ACCESS_TOKEN: 'private-token', DROPBOX_FOLDER: '/DAMAGE' };
async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'damage-hosting-'));
  t.after(() => rm(root, { recursive: true, force: true })); return root;
}
test('uploads once, caches across restart and refreshes links before four-hour expiry', async t => {
  const root = await fixture(t); let now = 1000, uploads = 0, links = 0, reads = 0;
  const fakeFetch = async (url, options) => {
    assert.equal(options.headers.Authorization, 'Bearer private-token');
    if (url.endsWith('/upload')) {
      uploads++; assert.equal(JSON.parse(options.headers['Dropbox-API-Arg']).path, `${uploads === 1 ? '/DAMAGE' : '/OTHER'}/project/references/video-one.mp4`);
      assert.equal(options.body.toString(), 'video bytes'); return Response.json({ id: 'id:uploaded' });
    }
    assert.equal(JSON.parse(options.body).path, 'id:uploaded'); links++;
    return Response.json({ link: `https://media.example/video-${links}.mp4` });
  };
  const read = async () => { reads++; return Buffer.from('video bytes'); };
  let host = new VideoHosting(root, fakeFetch, () => now);
  const first = await host.url(settings, 'project', asset, read);
  host = new VideoHosting(root, fakeFetch, () => now);
  assert.equal(await host.url(settings, 'project', asset, read), first);
  now += LINK_LIFETIME - 9 * 60 * 1000;
  assert.notEqual(await host.url(settings, 'project', asset, read), first);
  now += LINK_LIFETIME + 1;
  await host.url(settings, 'project', asset, read);
  assert.deepEqual([uploads, links, reads], [1, 3, 1]);
  const cache = await readFile(host.file, 'utf8'); assert.equal(cache.includes('private-token'), false);
  await host.url({ ...settings, DROPBOX_FOLDER: '/OTHER' }, 'project', asset, read);
  assert.equal(uploads, 2);
});
test('retains upload after link failure and restores a remotely deleted file', async t => {
  const root = await fixture(t); let uploads = 0, links = 0;
  const fakeFetch = async url => {
    if (url.endsWith('/upload')) { uploads++; return Response.json({ id: 'id:uploaded' }); }
    links++;
    if (links === 1) return Response.json({}, { status: 403 });
    if (links === 2) return Response.json({ error: { '.tag': 'path', path: { '.tag': 'not_found' } } }, { status: 409 });
    return Response.json({ link: 'https://media.example/restored.mp4' });
  };
  const host = new VideoHosting(root, fakeFetch);
  await assert.rejects(host.url(settings, 'project', asset, async () => Buffer.from('v')), /files.content.read/);
  assert.equal(uploads, 1);
  await host.url(settings, 'project', asset, async () => Buffer.from('v'));
  assert.equal(uploads, 2); assert.equal(links, 3);
});
test('requires credentials, blocks unsupported videos and refreshes OAuth credentials', async t => {
  const host = new VideoHosting(await fixture(t), async (url, options) => {
    if (url.endsWith('/token')) { assert.equal(options.body.get('grant_type'), 'refresh_token'); return Response.json({ access_token: 'renewed' }); }
    assert.equal(options.headers.Authorization, 'Bearer renewed');
    return Response.json(url.endsWith('/upload') ? { id: 'id:one' } : { link: 'https://media.example/video.mp4' });
  });
  await assert.rejects(host.url({}, 'project', asset, async () => Buffer.from('v')), /Dropbox access token/);
  await assert.rejects(host.url(settings, 'project', { ...asset, mime: 'video/webm' }, async () => Buffer.from('v')), /MP4 video or WAV\/MP3 audio/);
  await host.url({ DROPBOX_REFRESH_TOKEN: 'refresh', DROPBOX_APP_KEY: 'app', DROPBOX_APP_SECRET: 'secret' }, 'project', asset, async () => Buffer.from('v'));
});
