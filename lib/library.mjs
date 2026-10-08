import { createHash, createHmac } from 'node:crypto';
import { assert } from './domain.mjs';

export async function listHumanAssets(settings, fetchImpl = fetch) {
  const ak = settings.BYTEPLUS_ACCESS_KEY, sk = settings.BYTEPLUS_SECRET_KEY;
  assert(ak && sk, 'Add Access Key and Secret Key in Connections first.', 503);
  const host = 'ark.ap-southeast-1.byteplusapi.com';
  const hash = value => createHash('sha256').update(value).digest('hex');
  const hmac = (key, value) => createHmac('sha256', key).update(value).digest();
  const items = []; let token;
  do {
    const body = JSON.stringify({ Filter: { GroupType: 'LivenessFace', Statuses: ['Active'] }, MaxResults: 100, ProjectName: settings.BYTEPLUS_PROJECT_NAME || 'default', ...(token ? { NextToken: token } : {}) });
    const date = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
    const day = date.slice(0, 8), scope = `${day}/ap-southeast-1/ark/request`;
    const query = 'Action=ListAssets&Version=2024-01-01';
    const signed = 'content-type;host;x-content-sha256;x-date';
    const digest = hash(body);
    const canonical = `POST\n/\n${query}\ncontent-type:application/json\nhost:${host}\nx-content-sha256:${digest}\nx-date:${date}\n\n${signed}\n${digest}`;
    const key = hmac(hmac(hmac(hmac(sk, day), 'ap-southeast-1'), 'ark'), 'request');
    const signature = hmac(key, `HMAC-SHA256\n${date}\n${scope}\n${hash(canonical)}`).toString('hex');
    const response = await fetchImpl(`https://${host}/?${query}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Date': date, 'X-Content-Sha256': digest, Authorization: `HMAC-SHA256 Credential=${ak}/${scope}, SignedHeaders=${signed}, Signature=${signature}` }, body, signal: AbortSignal.timeout(30000) });
    const result = await response.json();
    const error = result.ResponseMetadata?.Error;
    assert(response.ok && !error, error?.Message || 'Could not retrieve the asset library.', 502);
    items.push(...(result.Result?.Items || [])); token = result.Result?.NextToken;
    assert(items.length <= 10000, 'Asset library is too large to load at once.', 400);
  } while (token);
  return items;
}
