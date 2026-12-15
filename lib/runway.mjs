import { assert } from './domain.mjs';

const apiBase = 'https://api.dev.runwayml.com/v1';
const rejectedStatuses = [400, 401, 402, 403, 404, 405, 410, 413, 415, 422, 429];
const taskStates = { PENDING: 'queued', THROTTLED: 'queued', RUNNING: 'running', SUCCEEDED: 'succeeded', FAILED: 'failed', CANCELLED: 'cancelled' };
export const runwayRatios = { '16:9': '1280:720', '9:16': '720:1280', '1:1': '960:960', '4:3': '1104:832', '3:4': '832:1104', '21:9': '1584:672' };

export function runwayAdapter(key, fetchImpl = fetch) {
  async function request(path, body, tags) {
    assert(key(), 'Add a Runway API key in Connections before generating.', 503);
    const response = await fetchImpl(apiBase + path, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${key()}`, 'X-Runway-Version': '2024-11-06', 'Content-Type': 'application/json', ...(tags ? { 'X-Runway-Tags': tags } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(60000),
    });
    let data;
    try { data = await response.json(); }
    catch { throw new Error('Runway returned an unreadable response.'); }
    if (!response.ok) throw Object.assign(new Error(typeof data.error === 'string' ? data.error : data.error?.message || data.message || 'Runway request failed.'), {
      status: 502, submissionRejected: Boolean(body) && rejectedStatuses.includes(response.status),
    });
    return data;
  }
  return {
    get connected() { return Boolean(key()); },
    async upload(asset, bytes) {
      assert(['image/png', 'image/jpeg', 'image/webp', 'video/mp4', 'video/webm', 'audio/wav', 'audio/mpeg'].includes(asset.mime), 'Use a supported image, video or audio file for Runway.');
      assert(bytes.length >= 512 && bytes.length <= 200 * 1024 * 1024, 'Runway uploads must be between 512 bytes and 200 MB.');
      const signed = await request('/uploads', { filename: asset.name, type: 'ephemeral' });
      assert(typeof signed.runwayUri === 'string' && signed.runwayUri.startsWith('runway://') && new URL(signed.uploadUrl).protocol === 'https:', 'Invalid Runway upload response.', 502);
      const form = new FormData();
      for (const [name, value] of Object.entries(signed.fields || {})) form.append(name, value);
      form.append('file', new Blob([bytes], { type: asset.mime }), asset.name);
      // Signed storage uploads must not receive the API key or a JSON content type.
      const response = await fetchImpl(signed.uploadUrl, { method: 'POST', body: form, signal: AbortSignal.timeout(120000) });
      assert(response.ok, 'Runway media upload failed. Try again before generating.', 502);
      return signed.runwayUri;
    },
    usage(projectId, startDate, beforeDate) {
      return request('/organization/usage', { startDate, beforeDate, tags: ['damageproject:' + projectId], groupBy: 'tag:damagetake' });
    },
    async submit(payload, job) {
      const tags = job?.cost?.tagProject ? 'damageproject:' + job.cost.tagProject + ',damagetake:' + job.id : undefined;
      const result = await request(payload.promptImage ? '/image_to_video' : '/text_to_video', payload, tags);
      assert(typeof result.id === 'string' && result.id, 'Runway did not confirm a task ID.', 502);
      return { id: result.id };
    },
    async retrieve(id) {
      const result = await request('/tasks/' + encodeURIComponent(id));
      assert(taskStates[result.status], 'Runway returned an unknown task status.', 502);
      return {
        status: taskStates[result.status], content: result.output?.[0] ? { video_url: result.output[0] } : {},
        ...(result.failure || result.failureCode ? { error: { message: [result.failure, result.failureCode].filter(Boolean).join(' · ') } } : {}),
      };
    },
  };
}
