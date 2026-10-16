import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtemp, rm, unlink } from 'node:fs/promises';
import { createServer } from '../server.mjs';
import { Store } from '../lib/store.mjs';
import { ElementLibrary } from '../lib/element-library.mjs';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==','base64');
async function fixture(t){
  const root=await mkdtemp('/tmp/damage-reveal-'),revealed=[];t.after(()=>rm(root,{recursive:true,force:true}));
  const server=createServer({dataDir:root,envFile:root+'/.env',revealFile:async file=>revealed.push(file)});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
  const origin=`http://127.0.0.1:${server.address().port}`,store=new Store(root);
  const req=async(route,from=origin)=>{const r=await fetch(origin+route,{method:'POST',headers:{Origin:from,'Content-Type':'application/json'},body:'{}'});return {status:r.status,data:await r.json()};};
  return {root,store,req,revealed};
}
test('Finder reveal resolves stored project assets and rejects unavailable files, unknown IDs and cross-origin actions',async t=>{
  const f=await fixture(t),p=await f.store.create('Reveal test');
  const a=await f.store.addAsset(p,{name:'test $(touch unwanted).png',mime:'image/png',bytes:png});
  const route=`/api/projects/${p.id}/assets/${a.id}/reveal`;
  assert.equal((await f.req(route)).status,200);assert.deepEqual(f.revealed,[f.store.assetPath(p,a)]);
  assert.equal((await f.req(route,'https://untrusted.example')).status,403);
  assert.equal((await f.req(`/api/projects/${p.id}/assets/${crypto.randomUUID()}/reveal`)).status,404);
  await unlink(f.store.assetPath(p,a));assert.equal((await f.req(route)).status,404);assert.equal(f.revealed.length,1);
});
test('Finder reveal uses the requested element media version rather than its replacement',async t=>{
  const f=await fixture(t),library=new ElementLibrary(f.root);
  const first=await library.save({name:'Character',referenceId:'character',snippet:'',sections:[]},null,{name:'first.png',mime:'image/png',bytes:png});
  await library.checkpoint(first.id,first.versionId,first.configId);
  const second=await library.save({name:'Changed'},first.id,{name:'second.png',mime:'image/png',bytes:png});
  assert.notEqual(first.versionId,second.versionId);
  assert.equal((await f.req(`/api/element-library/${first.id}/reveal?version=${first.versionId}`)).status,200);
  assert.equal((await f.req(`/api/element-library/${first.id}/reveal?version=${second.versionId}`)).status,200);
  assert.equal(f.revealed[0],(await library.assetPath(first.id,first.versionId)).file);
  assert.equal(f.revealed[1],(await library.assetPath(first.id,second.versionId)).file);
  assert.ok(f.revealed[0].includes(path.join('archive',first.versionId)));
  const empty=await library.save({name:'Empty',referenceId:'empty',snippet:'',sections:[]});
  assert.equal((await f.req(`/api/element-library/${empty.id}/reveal`)).status,404);
  assert.equal((await f.req(`/api/element-library/${first.id}/reveal?version=bad`)).status,400);
});
