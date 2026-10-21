import { randomUUID } from 'node:crypto';
import { assert } from './domain.mjs';
const base = 'https://api.higgsfield.ai';
export function higgsfieldAdapter(key, fetchImpl = fetch) {
  async function request(path, payload, idempotency) {
    assert(key(), 'Connect a Higgsfield API key in settings before generating.', 503);
    const response = await fetchImpl(base + path, { method: payload ? 'POST' : 'GET', headers: { Authorization: `Key ${key()}`, 'Content-Type': 'application/json', ...(idempotency ? { 'Idempotency-Key': idempotency } : {}) }, ...(payload ? { body: JSON.stringify(payload) } : {}), signal: AbortSignal.timeout(60000) });
    const data = await response.json();
    if (!response.ok) throw Object.assign(new Error(typeof data.error === 'string' ? data.error : data.error?.message || data.detail || 'Higgsfield request failed.'), {status:502,submissionRejected:Boolean(payload)&&[400,401,402,403,404,405,410,413,415,422,429].includes(response.status)});
    return data;
  }
  return {
    get connected() { return Boolean(key()); },
    async upload(asset, bytes) {
      assert(['image/png', 'image/jpeg', 'image/webp', 'video/mp4', 'audio/wav'].includes(asset.mime), 'Higgsfield references support PNG, JPEG, WebP, MP4 or WAV.');
      const signed = await request('/files/generate-upload-url', { content_type: asset.mime });
      assert(new URL(signed.upload_url).protocol === 'https:' && new URL(signed.public_url).protocol === 'https:', 'Invalid Higgsfield upload URL.', 502);
      const headers = { ...signed.upload_headers }; delete headers.Authorization; delete headers.authorization;
      const response = await fetchImpl(signed.upload_url, { method: 'PUT', headers, body: bytes, signal: AbortSignal.timeout(120000) });
      assert(response.ok, 'Higgsfield reference upload failed.', 502);
      return signed.public_url;
    },
    async submit(payload) {
      const { model, ...input } = payload;
      const result = await request('/' + model, input, randomUUID());
      return { id: result.request_id };
    },
    async retrieve(id) {
      const result = await request('/requests/' + encodeURIComponent(id) + '/status');
      const status = { in_progress: 'running', completed: 'succeeded', nsfw: 'failed', canceled: 'cancelled' }[result.status] || result.status;
      return { status, content: result.video?.url ? { video_url: result.video.url } : {}, error: result.error ? { message: typeof result.error === 'string' ? result.error : result.error.message || 'Higgsfield generation failed.' } : result.status === 'nsfw' ? { message: 'Higgsfield rejected this generation through content moderation.' } : undefined };
    },
  };
}
