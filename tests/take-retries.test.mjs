import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { Store } from '../lib/store.mjs';
import { defaultDraft } from '../lib/domain.mjs';
import { createServer } from '../server.mjs';
const id = () => crypto.randomUUID();
async function fixture(t, fetchImpl) {
  const root = await mkdtemp('/tmp/damage-retry-test-'); t.after(() => rm(root,{recursive:true,force:true}));
  const store = new Store(root), server = createServer({dataDir:root,envFile:root+'/.env',apiKey:'mock',fetchImpl});
  await new Promise(r => server.listen(0,'127.0.0.1',r)); t.after(() => new Promise(r => server.close(r)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const req = async (route, data, method='POST') => { const r = await fetch(origin+route,{method,headers:{Origin:origin,'Content-Type':'application/json'},...(data===undefined?{}:{body:JSON.stringify(data)})}); return {status:r.status,data:await r.json()}; };
  const p = await store.create('Retry checks'); p.draft.prompt = 'The current composer must stay unchanged';
  const failed = {id:id(),status:'failed',error:'Provider failed',provider:'modelark',providerId:'failed-task',draft:{...defaultDraft(),prompt:'Original prompt {note}',variables:[{name:'note',type:'text',value:'D4',defaultValue:'C4',required:true}],seed:42},createdAt:new Date().toISOString()};
  p.jobs = [failed]; await store.save(p);
  return {store,p,failed,req,base:`/api/projects/${p.id}`};
}
test('retry persists its attempt before provider I/O, deduplicates clicks and preserves the original snapshot and composer', async t => {
  let release; const gate = new Promise(r => release=r), sent=[];
  const f = await fixture(t, async (url, options) => { sent.push(JSON.parse(options.body)); await gate; return Response.json({id:'retry-provider-id'}); });
  t.after(() => release());
  const original = structuredClone(f.failed), composer = structuredClone(f.p.draft);
  const first = await f.req(`${f.base}/jobs/${f.failed.id}/retry`,{});
  assert.equal(first.status,201); assert.equal(first.data.status,'submitting');
  assert.equal(first.data.retryOfJobId,f.failed.id); assert.equal(first.data.draft.seed,42);
  assert.equal(sent[0].content[0].text,'Original prompt D4');
  const duplicate = await f.req(`${f.base}/jobs/${f.failed.id}/retry`,{});
  assert.equal(duplicate.data.id,first.data.id); assert.equal(sent.length,1);
  // A slow provider must not hold the project mutation queue.
  assert.equal((await f.req(`${f.base}/jobs/${f.failed.id}`,{favorite:true},'PATCH')).status,200);
  const pending = await f.store.get(f.p.id);
  assert.equal(pending.jobs.length,2); assert.equal(pending.jobs[1].retryJobId,first.data.id);
  assert.deepEqual(pending.jobs[1].draft,original.draft); assert.equal(pending.jobs[1].error,original.error); assert.deepEqual(pending.draft,composer);
  release();
  for (let n=0;n<30;n++) { if ((await f.store.get(f.p.id)).jobs[0].status==='queued') break; await new Promise(r=>setTimeout(r,5)); }
  const saved = await f.store.get(f.p.id); assert.equal(saved.jobs[0].providerId,'retry-provider-id'); assert.equal(saved.jobs[1].favorite,true);
});
test('unknown submissions require confirmation and retry failures retain their identity without duplicate paid requests', async t => {
  let calls=0;
  const f = await fixture(t, async () => { calls++; throw new Error('Connection interrupted'); });
  const p = await f.store.get(f.p.id); p.jobs[0].status='submission_unknown'; await f.store.save(p);
  assert.equal((await f.req(`${f.base}/jobs/${f.failed.id}/retry`,{})).status,409); assert.equal(calls,0);
  const retry=await f.req(`${f.base}/jobs/${f.failed.id}/retry`,{confirmUnknown:true}); assert.equal(retry.status,201);
  for (let n=0;n<30;n++) { if ((await f.store.get(f.p.id)).jobs[0].status==='submission_unknown') break; await new Promise(r=>setTimeout(r,5)); }
  assert.equal((await f.store.get(f.p.id)).jobs[0].status,'submission_unknown');
  await f.req(`${f.base}/jobs/${f.failed.id}/retry`,{confirmUnknown:true}); assert.equal(calls,1);
});
test('rerunning a failed native upscale uses the original draft task, and active takes cannot be rerun', async t => {
  const sent=[]; const f=await fixture(t,async (url,options)=>{sent.push(JSON.parse(options.body));return Response.json({id:'final-retry'});});
  const p=await f.store.get(f.p.id), source={id:id(),providerId:'original-draft-task',status:'succeeded',assetId:'preview-video',draft:{...defaultDraft(),model:'dreamina-seedance-2-5-260628',draftMode:true,resolution:'480p'},createdAt:new Date().toISOString()};
  p.jobs.push(source); p.jobs[0].sourceDraftJobId=source.id; p.jobs[0].draft={...source.draft,draftMode:false,resolution:'1080p'}; await f.store.save(p);
  const retry=await f.req(`${f.base}/jobs/${f.failed.id}/retry`,{}); assert.equal(retry.status,201);
  assert.equal(retry.data.sourceDraftJobId,source.id); assert.deepEqual(sent[0].content,[{type:'draft_task',draft_task:{id:'original-draft-task'}}]);
  assert.equal((await f.req(`${f.base}/jobs/${retry.data.id}/retry`,{})).status,400);
  assert.equal((await f.req(`${f.base}/jobs/${id()}/retry`,{})).status,404);
});

test('successful takes can be rerun without changing their video, favorite, watched state or original prompt', async t => {
  const sent=[]; const f=await fixture(t,async (url,options)=>{sent.push(JSON.parse(options.body));return Response.json({id:'successful-rerun'});});
  const p=await f.store.get(f.p.id),source=p.jobs[0];
  source.status='succeeded'; source.assetId='original-output'; source.favorite=true; source.watchedAt='2026-10-18T10:00:00Z'; delete source.error;
  source.draft.duration=5; source.draft.resolution='480p';
  const before=structuredClone(source); await f.store.save(p);
  const rerun=await f.req(`${f.base}/jobs/${source.id}/retry`,{});
  assert.equal(rerun.status,201); assert.notEqual(rerun.data.id,source.id);
  assert.equal(rerun.data.retryOfJobId,source.id); assert.equal(rerun.data.assetId,undefined);
  assert.equal(rerun.data.draft.duration,5); assert.equal(rerun.data.draft.resolution,'480p');
  assert.equal(rerun.data.draft.seed,42); assert.equal(sent[0].content[0].text,'Original prompt D4');
  const saved=await f.store.get(p.id),original=saved.jobs.find(j=>j.id===source.id);
  for(const key of ['assetId','status','favorite','watchedAt','draft'])assert.deepEqual(original[key],before[key]);
  assert.deepEqual(saved.draft,p.draft);
  const repeated=await f.req(`${f.base}/jobs/${source.id}/retry`,{});
  assert.equal(repeated.data.id,rerun.data.id); assert.equal(sent.length,1);
});

test('generation notes persist independently from the executed snapshot and accept clearing', async t => {
  const f=await fixture(t,()=>{throw new Error('Notes must not submit to a provider');});
  const route=`${f.base}/jobs/${f.failed.id}`;
  const notes='Breath starts early.\nTry the alternate opening.';
  assert.equal((await f.req(route,{notes},'PATCH')).status,200);
  let saved=await f.store.get(f.p.id);
  assert.equal(saved.jobs[0].notes,notes);
  assert.deepEqual(saved.jobs[0].draft,f.failed.draft);
  assert.equal(saved.jobs[0].status,'failed');
  assert.equal((await f.req(route,{notes:42},'PATCH')).status,400);
  assert.equal((await f.req(route,{notes:'x'.repeat(20001)},'PATCH')).status,400);
  assert.equal((await f.req(route,{notes:'',favorite:true},'PATCH')).status,200);
  saved=await f.store.get(f.p.id);assert.equal(saved.jobs[0].notes,'');assert.equal(saved.jobs[0].favorite,true);
});

test('manual reruns choose a different recorded seed only when requested', async t => {
  const sent=[]; const f=await fixture(t,async(_url,options)=>{sent.push(JSON.parse(options.body));return Response.json({id:'varied-task'});});
  const result=await f.req(`${f.base}/jobs/${f.failed.id}/retry`,{newSeed:true});
  assert.equal(result.status,201);assert.notEqual(result.data.draft.seed,42);
  assert.equal(result.data.seedSelection.mode,'random');assert.equal(result.data.seedSelection.originalJobId,f.failed.id);
  assert.equal(sent[0].seed,result.data.draft.seed);
  const duplicate=await f.req(`${f.base}/jobs/${f.failed.id}/retry`,{newSeed:true});
  assert.equal(duplicate.data.id,result.data.id);assert.equal(sent.length,1);
  assert.equal((await f.store.get(f.p.id)).jobs.find(j=>j.id===f.failed.id).draft.seed,42);
});
