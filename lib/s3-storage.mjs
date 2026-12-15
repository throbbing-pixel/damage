import { createHash, createHmac } from 'node:crypto';
import { assert } from './domain.mjs';

const hash = data => createHash('sha256').update(data).digest('hex');
const sign = (key, data) => createHmac('sha256', key).update(data).digest();
const encode = s => encodeURIComponent(s).replace(/[!'()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase());

// S3 Signature Version 4, host-only signed headers. Never log or persist the request URL.
export function presign({host,region,access,secret}, method, key, ttl, now = Date.now()) {
  const stamp = new Date(now).toISOString().replace(/[:-]|\.\d{3}/g,'');
  const day = stamp.slice(0,8), scope = day+'/'+region+'/s3/aws4_request';
  const query = Object.entries({
    'X-Amz-Algorithm':'AWS4-HMAC-SHA256', 'X-Amz-Credential':access+'/'+scope,
    'X-Amz-Date':stamp, 'X-Amz-Expires':String(ttl), 'X-Amz-SignedHeaders':'host'
  }).map(([k,v])=>k+'='+encode(v)).join('&');
  const uri = '/'+key.split('/').map(encode).join('/');
  const request = [method,uri,query,'host:'+host+'\n','host','UNSIGNED-PAYLOAD'].join('\n');
  const signingKey = [day,region,'s3','aws4_request'].reduce(sign,'AWS4'+secret);
  const signature = sign(signingKey,['AWS4-HMAC-SHA256',stamp,scope,hash(request)].join('\n')).toString('hex');
  return 'https://'+host+uri+'?'+query+'&X-Amz-Signature='+signature;
}

export const presets = {
  r2: { name:'Cloudflare R2', fields:['account','bucket','prefix'], endpoint:c=>c.account+'.r2.cloudflarestorage.com' },
  aws: { name:'Amazon S3', fields:['region','bucket','prefix'], endpoint:c=>'s3.'+c.region+'.amazonaws.com' },
  b2: { name:'Backblaze B2', fields:['region','bucket','prefix'], endpoint:c=>'s3.'+c.region+'.backblazeb2.com' },
  s3: { name:'Custom S3', fields:['host','region','bucket','prefix'], endpoint:c=>c.host },
};

export function s3Storage(id, config, fetchImpl) {
  const preset = presets[id], {access,secret,bucket,prefix='DAMAGE'} = config;
  const region = id==='r2' ? 'auto' : config.region;
  assert(access && secret, 'Add both storage credentials.');
  assert(/^[a-z0-9][a-z0-9-]{0,62}$/.test(region || ''),'Check the storage region.');
  if (id==='r2') assert(/^[a-f0-9]{32}$/.test(config.account || ''),'Enter the 32-character R2 account ID.');
  assert(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket || '') && !bucket.includes('..'),'Check the bucket name.');
  assert(/^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/.test(prefix),'Use letters, digits, underscores, hyphens and slashes for the folder.');
  const host = preset.endpoint(config);
  assert(typeof host==='string' && /^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*(?::\d{1,5})?$/.test(host) &&
    new URL('https://'+host).host===host, 'Use a lowercase HTTPS hostname without a path.');
  const credentials = {host,region,access,secret};
  const object = key=>bucket+'/'+prefix+'/'+key;
  async function request(method, key, bytes, mime) {
    const url = presign(credentials,method,key,900);
    let response;
    try {
      response = await fetchImpl(url,{method,redirect:'error',signal:AbortSignal.timeout(120000),
        ...(bytes ? {body:bytes,headers:{'Content-Type':mime || 'application/octet-stream'}} : {})});
    } catch { assert(false, preset.name+' request failed. Check the endpoint and network.',502); }
    if (response.status===404 && method==='HEAD' && key!==bucket) return null;
    assert(response.ok,preset.name+' returned HTTP '+response.status+'. Check bucket, region and permissions.',502);
    return response;
  }
  return {
    id, name:preset.name, root:bucket+'/'+prefix, identity:hash(JSON.stringify([id,host,region,bucket,prefix,access])),
    async check() { await request('HEAD',bucket); return {name:preset.name}; },
    async put(key,bytes,mime) { await request('PUT',object(key),bytes,mime); return key; },
    async get(key) { return request('GET',object(key)); },
    async exists(key) { return Boolean(await request('HEAD',object(key))); },
    async link(key,ttl,now) {
      if (!await this.exists(key)) return null;
      return {url:presign(credentials,'GET',object(key),ttl,now),expiresAt:now+ttl*1000};
    },
  };
}
