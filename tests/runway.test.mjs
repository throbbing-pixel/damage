import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../server.mjs';
import { defaultDraft } from '../lib/domain.mjs';
import { Store } from '../lib/store.mjs';
import { runwayAdapter } from '../lib/runway.mjs';

const draft = () => ({ ...defaultDraft(), provider: 'runway', model: 'gen4.5', audio: false, prompt: 'A paper bird flies.' });
const png = Buffer.concat([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9i0AAAAASUVORK5CYII=', 'base64'), Buffer.alloc(512)]);
async function fixture(t, fetchImpl) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'damage-runway-'));
  const server = createServer({ dataDir: root, envFile: path.join(root, '.env'), runwayKey: '', fetchImpl });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  t.after(async () => { await new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }); await rm(root, { recursive: true, force: true }); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const request = (url, method = 'GET', data) => fetch(origin + url, { method, headers: { Origin: origin, ...(data ? { 'Content-Type': 'application/json' } : {}) }, ...(data ? { body: JSON.stringify(data) } : {}) });
  const store = new Store(root), project = await (await request('/api/projects', 'POST', { name: 'Runway test' })).json();
  const base = `/api/projects/${project.id}`;
  await request('/api/settings', 'POST', { RUNWAYML_API_SECRET: 'fixture-runway-key' });
  return { request, root, project, store, base };
}
function checkHeaders(options) {
  assert.equal(options.headers.Authorization, 'Bearer fixture-runway-key');
  assert.equal(options.headers['X-Runway-Version'], '2024-11-06');
}

test('Runway credentials, text generation, polling and video download preserve executed provenance', async t => {
  const calls = []; let state = 'PENDING', downloads = 0;
  const { request, root, base } = await fixture(t, async (url, options) => {
    url = String(url);
    if (url === 'https://media.example/runway.mp4') { downloads++; assert.equal(options?.headers?.Authorization, undefined); return new Response('mock runway video'); }
    checkHeaders(options); calls.push({ url, body: options.body && JSON.parse(options.body) });
    if (options.method === 'POST') return Response.json({ id: 'runway-task' });
    return Response.json({ status: state, ...(state === 'SUCCEEDED' ? { output: ['https://media.example/runway.mp4'] } : {}) });
  });
  const config = await (await request('/api/config')).json();
  assert.equal(config.providers.find(p => p.id === 'runway').connected, true);
  assert.equal(JSON.stringify(config).includes('fixture-runway-key'), false);
  assert.match(await readFile(path.join(root, '.env'), 'utf8'), /RUNWAYML_API_SECRET/);
  const settings = await (await request('/api/settings')).json();
  assert.equal(settings.configured.RUNWAYML_API_SECRET, true);
  assert.ok(!JSON.stringify(settings).includes('fixture-runway-key'));
  const input = { ...draft(), prompt: '', duration: 2, ratio: '9:16', variables: [{ name: 'subject', type: 'text', required: true, value: 'paper bird' }], sections: [{ id: 'scene', title: 'SCENE', text: 'A {subject} flies.' }] };
  const preview = await request(base + '/prompt-preview', 'POST', input);
  assert.equal(preview.status, 200); assert.deepEqual(await preview.json(), { prompt: 'SCENE\nA paper bird flies.' }); assert.equal(calls.length, 0);
  const response = await request(base + '/jobs', 'POST', input); assert.equal(response.status, 201);
  const job = await response.json(); assert.equal(job.provider, 'runway'); assert.equal(job.providerId, 'runway-task');
  assert.deepEqual(calls[0], { url: 'https://api.dev.runwayml.com/v1/text_to_video', body: { model: 'gen4.5', promptText: 'SCENE\nA paper bird flies.', duration: 2, ratio: '720:1280', seed: job.draft.seed } });
  assert.equal(job.draft.submittedPrompt, 'SCENE\nA paper bird flies.');
  for (const [native, expected] of [['THROTTLED', 'queued'], ['RUNNING', 'running'], ['SUCCEEDED', 'succeeded']]) {
    state = native;
    const result = await (await request(`${base}/jobs/${job.id}/refresh`, 'POST', {})).json();
    assert.equal(result.status, expected);
  }
  const saved = await (await request(base)).json(), completed = saved.jobs[0];
  assert.ok(completed.assetId); assert.equal(saved.assets[0].folder, 'generations');
  const video = await request(`${base}/assets/${completed.assetId}/file?download`);
  assert.match(video.headers.get('content-disposition'), /attachment/); assert.equal(await video.text(), 'mock runway video');
  await request(`${base}/jobs/${job.id}/refresh`, 'POST', {}); assert.equal(downloads, 1);
});

test('Runway image aliases use a first-frame upload, preview never uploads, reruns renew ephemeral media', async t => {
  let signed = 0, storage = 0; const submissions = [];
  const { request, store, project, base } = await fixture(t, async (url, options) => {
    url = String(url);
    if (url === 'https://storage.example/upload') {
      storage++; assert.equal(options.headers, undefined); assert.ok(options.body instanceof FormData);
      assert.equal(options.body.get('key'), 'signed-storage-key');
      assert.equal(options.body.get('file').name, 'hero.png'); assert.equal(options.body.get('file').type, 'image/png');
      assert.deepEqual(Buffer.from(await options.body.get('file').arrayBuffer()), png); return new Response('');
    }
    if (url === 'https://media.example/take.mp4') return new Response('take');
    checkHeaders(options);
    if (url.endsWith('/uploads')) { signed++; assert.deepEqual(JSON.parse(options.body), { filename: 'hero.png', type: 'ephemeral' }); return Response.json({ uploadUrl: 'https://storage.example/upload', fields: { key: 'signed-storage-key' }, runwayUri: `runway://image-${signed}` }); }
    if (options.method === 'POST') { submissions.push(JSON.parse(options.body)); assert.ok(url.endsWith('/image_to_video')); return Response.json({ id: 'image-task-' + submissions.length }); }
    return Response.json({ status: 'SUCCEEDED', output: ['https://media.example/take.mp4'] });
  });
  const asset = await store.addAsset(project, { name: 'hero.png', mime: 'image/png', bytes: png });
  const input = { ...draft(), model: 'gen4_turbo', ratio: '4:3', seed: 123, prompt: 'Animate @hero. Preserve @hero.', referenceMode: 'asset-aliases', assetAliases: [{ id: 'hero', assetId: asset.id }] };
  const preview = await request(base + '/prompt-preview', 'POST', input);
  assert.equal(preview.status, 200); assert.deepEqual(await preview.json(), { prompt: 'Animate the first-frame image. Preserve the first-frame image.' }); assert.equal(signed, 0);
  const response = await request(base + '/jobs', 'POST', input); assert.equal(response.status, 201);
  const job = await response.json();
  assert.deepEqual(submissions[0], { model: 'gen4_turbo', promptText: 'Animate the first-frame image. Preserve the first-frame image.', duration: 5, ratio: '1104:832', seed: 123, promptImage: 'runway://image-1' });
  await request(`${base}/jobs/${job.id}/refresh`, 'POST', {});
  const rerun = await request(`${base}/jobs/${job.id}/retry`, 'POST', {}); assert.equal(rerun.status, 201);
  const retried = await rerun.json();
  let saved;
  for (let i = 0; i < 25; i++) {
    saved = (await (await request(base)).json()).jobs.find(j => j.id === retried.id);
    if (saved.status !== 'submitting') break;
  }
  assert.equal(saved.status, 'queued'); assert.equal(saved.providerId, 'image-task-2');
  assert.equal(signed, 2); assert.equal(storage, 2); assert.equal(submissions[1].promptImage, 'runway://image-2');
});

test('Runway validates unsupported settings, references and expanded prompt length before provider work', async t => {
  let calls = 0;
  const { request, store, project, base } = await fixture(t, async () => { calls++; throw new Error('Provider should not be called'); });
  const video = await store.addAsset(project, { name: 'motion.mp4', mime: 'video/mp4', bytes: png });
  const audio = await store.addAsset(project, { name: 'sound.wav', mime: 'audio/wav', bytes: png });
  const image = await store.addAsset(project, { name: 'hero.png', mime: 'image/png', bytes: png });
  const tiny = await store.addAsset(project, { name: 'tiny.png', mime: 'image/png', bytes: png.subarray(0, 100) });
  const alias = asset => ({ referenceMode: 'asset-aliases', assetAliases: [{ id: 'hero', assetId: asset.id }] });
  for (const [changes, error] of [
    [{ model: 'gen4_turbo' }, /requires a first-frame/],
    [{ model: 'gen4_turbo', duration: 6 }, /supported duration/],
    [{ audio: true }, /silent video/],
    [{ duration: 1 }, /2–10/],
    [{ resolution: '1080p' }, /resolution/],
    [{ ratio: '1:1' }, /16:9 or 9:16/],
    [{ ...alias(video) }, /audio, video/],
    [{ ...alias(audio) }, /audio, video/],
    [{ ...alias(tiny) }, /512 bytes/],
    [{ referenceMode: 'asset-aliases', assetAliases: [{ id: 'human', source: 'human', assetId: 'private', mediaType: 'Image' }] }, /Real Human/],
    [{ references: [image.id, video.id] }, /up to 1/],
    [{ prompt: '{long}', variables: [{ name: 'long', type: 'text', required: true, value: 'a'.repeat(1001) }] }, /1,000/],
  ]) {
    const response = await request(base + '/jobs', 'POST', { ...draft(), ...changes });
    assert.equal(response.status, 400); assert.match((await response.json()).error, error);
  }
  assert.equal(calls, 0); assert.equal((await (await request(base)).json()).jobs.length, 0);
});

test('Kling 4 text previews never call the provider; submission uses native size and always-on audio contract', async t => {
  const submissions = [];
  const { request, base } = await fixture(t, async (url, options) => {
    checkHeaders(options); assert.ok(String(url).endsWith('/text_to_video'));
    submissions.push(JSON.parse(options.body)); return Response.json({ id: 'kling-task' });
  });
  const input = { ...draft(), model: 'kling_4', audio: true, duration: 4, ratio: '1:1', resolution: '1080p', prompt: 'A singer sustains {note}.', variables: [{ name: 'note', type: 'text', required: true, value: 'A4 (440 Hz)' }] };
  const kling = (await (await request('/api/config')).json()).providers.find(p => p.id === 'runway').models.find(m => m.id === 'kling_4');
  assert.equal(kling.name, 'Kling 4.0'); assert.equal(kling.audioRequired, true); assert.equal(kling.supportsSeed, false);
  const preview = await request(base + '/prompt-preview', 'POST', input);
  assert.equal(preview.status, 200); assert.deepEqual(await preview.json(), { prompt: 'A singer sustains A4 (440 Hz).' }); assert.equal(submissions.length, 0);
  for (const changes of [{ audio: false }, { seed: 123 }, { ratio: '4:3' }, { duration: 2 }, { duration: 31 }, { references: ['unused'] }]) {
    const rejected = await request(base + '/jobs', 'POST', { ...input, ...changes });
    assert.equal(rejected.status, 400); assert.equal(submissions.length, 0);
  }
  for (const [resolution, ratio, expected] of [['720p','1:1','940:940'],['1080p','1:1','1440:1440'],['720p','21:9','1460:624'],['1080p','21:9','2200:940'],['720p','16:9','1280:720'],['1080p','16:9','1920:1080'],['720p','9:16','720:1280'],['1080p','9:16','1080:1920']]) {
    const result = await request(base + '/jobs', 'POST', { ...input, resolution, ratio });
    assert.equal(result.status, 201);
    const job = await result.json(); assert.equal(job.draft.audio, true); assert.equal(job.provider, 'runway');
    assert.deepEqual(submissions.at(-1), { model: 'kling_4', promptText: 'A singer sustains A4 (440 Hz).', duration: 4, ratio: expected });
  }
  const longPrompt = { ...input, prompt: 'A detailed scene. '.repeat(100) };
  const expanded = await (await request(base + '/prompt-preview', 'POST', longPrompt)).json();
  assert.equal(expanded.prompt, longPrompt.prompt);
  assert.equal(submissions.length, 8, 'Preview must not submit a paid request');
});

test('Runway batch variations submit native payloads and preserve the provider on every take', async t => {
  const submissions = [];
  const { request, base } = await fixture(t, async (url, options) => {
    checkHeaders(options); assert.ok(String(url).endsWith('/text_to_video'));
    submissions.push(JSON.parse(options.body)); return Response.json({ id: 'batch-task-' + submissions.length });
  });
  const response = await request(base + '/job-batches', 'POST', { draft: draft(), count: 3 });
  assert.equal(response.status, 201);
  const { jobs } = await response.json(); assert.equal(jobs.length, 3);
  let saved;
  for (let i = 0; i < 25; i++) {
    saved = (await (await request(base)).json()).jobs;
    if (saved.every(j => j.status !== 'submitting')) break;
  }
  assert.equal(submissions.length, 3);
  assert.ok(saved.every(j => j.provider === 'runway' && j.status === 'queued' && j.draft.submittedPrompt === 'A paper bird flies.'));
  assert.ok(submissions.every(payload => Number.isInteger(payload.seed) && payload.seed >= 0 && payload.promptText === 'A paper bird flies.'));
});

test('Runway failures retain details and uncertain submissions are never automatically resubmitted', async t => {
  let response = Response.json({ id: 'failed-task' }), posts = 0;
  const { request, base } = await fixture(t, async (_url, options) => {
    checkHeaders(options);
    if (options.method === 'POST') { posts++; return response.clone(); }
    return Response.json({ status: 'FAILED', failure: 'Image rejected', failureCode: 'SAFETY.INPUT' });
  });
  const job = await (await request(base + '/jobs', 'POST', draft())).json();
  const failed = await (await request(`${base}/jobs/${job.id}/refresh`, 'POST', {})).json();
  assert.equal(failed.status, 'failed'); assert.match(failed.error, /Image rejected.*SAFETY.INPUT/);
  response = Response.json({ error: 'Insufficient credits' }, { status: 402 });
  const rejected = await (await request(base + '/jobs', 'POST', draft())).json();
  assert.equal(rejected.status, 'failed'); assert.match(rejected.error, /Insufficient credits/);
  response = Response.json({ error: 'Temporary server error' }, { status: 500 });
  const uncertain = await (await request(base + '/jobs', 'POST', draft())).json();
  assert.equal(uncertain.status, 'submission_unknown'); assert.match(uncertain.error, /Check the provider console/); assert.equal(posts, 3);
});

test('Runway adapter rejects missing keys, unknown statuses, missing IDs and failed signed uploads', async () => {
  const disconnected = runwayAdapter(() => ''); assert.equal(disconnected.connected, false);
  await assert.rejects(disconnected.submit({}), /API key/);
  await assert.rejects(runwayAdapter(() => 'test', async () => Response.json({ status: 'NEW_STATE' })).retrieve('id'), /unknown task status/);
  await assert.rejects(runwayAdapter(() => 'test', async () => Response.json({})).submit({ promptText: 'Scene' }), /task ID/);
  const calls = [];
  const upload = runwayAdapter(() => 'test', async (url, options) => { calls.push(url); return url.endsWith('/uploads') ? Response.json({ runwayUri: 'runway://image', uploadUrl: 'https://storage.example/upload', fields: {} }) : new Response('', { status: 403 }); });
  await assert.rejects(upload.upload({ name: 'image.png', mime: 'image/png' }, png), /upload failed/); assert.equal(calls.length, 2);
  const cancelled = await runwayAdapter(() => 'test', async () => Response.json({ status: 'CANCELLED' })).retrieve('id');
  assert.equal(cancelled.status, 'cancelled');
});

test('Runway Seedance 2.5 preserves full prompts, audio guides, seed and 480p portrait settings without uploading during preview', async t => {
  const calls = [];
  const { request, store, base, project } = await fixture(t, async (url, options) => {
    calls.push({ url: String(url), body: options.body && JSON.parse(options.body) });
    return Response.json({ id: 'seedance-runway-task' });
  });
  const saved = await store.get(project.id);
  const audio = await store.addAsset(saved, { name: 'pitch.wav', mime: 'audio/wav', bytes: Buffer.alloc(1024, 1) });
  const input = { ...draft(), model: 'seedance2_5', audio: true, duration: 4, resolution: '480p', ratio: '9:16', seed: 42, prompt: '', referenceMode: 'asset-aliases', references: [audio.id], assetAliases: [{ id: 'pitch', source: 'local', assetId: audio.id, mediaType: 'Audio' }], variables: [{ name: 'note', type: 'text', required: true, value: 'A#4' }], sections: [{ id: 'sound', title: 'SOUND', text: 'Match @pitch at {note}. ' + 'Keep singing. '.repeat(100) }] };
  const preview = await request(base + '/prompt-preview', 'POST', input);
  assert.equal(preview.status, 200);
  const { prompt } = await preview.json();
  assert.match(prompt, /Match @Audio 1 at A#4/);
  assert.ok(prompt.length > 1000); assert.equal(calls.length, 0);
  const result = await request(base + '/jobs', 'POST', input);
  assert.equal(result.status, 201);
  const job = await result.json();
  assert.equal(job.provider, 'runway'); assert.equal(job.draft.model, 'seedance2_5');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.dev.runwayml.com/v1/text_to_video');
  const body = calls[0].body;
  assert.equal(body.model, 'seedance2_5'); assert.equal(body.ratio, '480:854');
  assert.equal(body.audio, true); assert.equal(body.duration, 4); assert.equal(body.seed, 42);
  assert.equal(body.promptText, prompt);
  assert.equal(body.referenceAudio[0].type, 'audio');
  assert.match(body.referenceAudio[0].uri, /^data:audio\/wav;base64,/);
  assert.equal(body.promptImage, undefined); assert.equal(body.resolution, undefined);
});

test('Runway Seedance supports text-only 1080p and records a concrete random seed, while Gen-4 media restrictions remain unchanged', async t => {
  const calls = [];
  const { request, base } = await fixture(t, async (url, options) => { calls.push(JSON.parse(options.body)); return Response.json({ id: 'seedance-task' }); });
  const response = await request(base + '/jobs', 'POST', { ...draft(), model: 'seedance2_5', resolution: '1080p', ratio: '1:1', duration: 4, audio: true });
  assert.equal(response.status, 201);
  assert.equal(calls[0].ratio, '1440:1440'); assert.ok(Number.isInteger(calls[0].seed) && calls[0].seed >= 0);
  const rejected = await request(base + '/payload', 'POST', { ...draft(), model: 'seedance2_5', draftMode: true, resolution: '480p' });
  assert.equal(rejected.status, 400);
});
