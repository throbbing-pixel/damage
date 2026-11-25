import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {Store} from '../lib/store.mjs';
import {defaultDraft} from '../lib/domain.mjs';
import {generationBatchPlan} from '../lib/generation-batches.mjs';
import {createServer} from '../server.mjs';
const id=()=>crypto.randomUUID();
const wait=async fn=>{for(let i=0;i<400;i++){const v=await fn();if(v)return v;await new Promise(r=>setTimeout(r,10));}assert.fail('Generation state did not settle');};
const d=(title,note='C4')=>({...defaultDraft(),title,prompt:'Sing {note}',variables:[{name:'note',type:'text',required:true,value:note}],referenceMode:'asset-aliases',assetAliases:[],sections:[]});
function projectFixture(){const prompts=Array.from({length:12},(_,i)=>{const promptId=id();return{id:promptId,name:'Singer '+i,draft:{...d('Singer '+i,i%2?'D4':'C4'),promptId}};});return {id:id(),prompts:[...prompts,{id:id(),name:'Archived',archivedAt:'2026-01-01',draft:d('Archived')},{id:id(),name:'Deleted',deletedAt:'2026-01-01',draft:d('Deleted')}],jobs:[],draft:d('Keep composer')};}
async function fixture(t,fetchImpl,options={}){
 const root=await mkdtemp('/tmp/damage-generation-batches-');const store=new Store(root);const p=await store.create('Batch tests');Object.assign(p,projectFixture(),{id:p.id});await store.save(p);
 const server=createServer({dataDir:root,envFile:root+'/.env',apiKey:'mock',fetchImpl,...options});await new Promise(r=>server.listen(0,'127.0.0.1',r));const servers=[server];t.after(async()=>{for(const instance of servers)await new Promise(r=>instance.close(r));await wait(async()=>!(await store.get(p.id)).jobs.some(j=>j.status==='submitting'));await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:50});});
 const origin='http://127.0.0.1:'+server.address().port,base='/api/projects/'+p.id;
 const req=async(route,data,method='POST')=>{const r=await fetch(origin+route,{method,headers:{Origin:origin,'Content-Type':'application/json'},...(data?{body:JSON.stringify(data)}:{})});return{status:r.status,data:await r.json()};};return{root,store,p,server,servers,origin,base,req};
}
test('all-active planning validates exact scope, one request per prompt and bounded retries',()=>{
 const project=projectFixture(),promptIds=project.prompts.slice(0,12).map(p=>p.id),input={allActive:true,promptIds,count:1,retryOnError:true,maxRetries:2};
 const plan=generationBatchPlan(project,input);assert.equal(plan.entries.length,12);assert.equal(plan.maxRetries,2);
 assert.throws(()=>generationBatchPlan(project,{...input,count:2}),/one request/);
 assert.throws(()=>generationBatchPlan(project,{...input,maxRetries:6}),/0-5/);
 assert.throws(()=>generationBatchPlan(project,{...input,promptIds:promptIds.slice(1)}),/changed/);
 assert.throws(()=>generationBatchPlan(project,{...input,drafts:[{promptId:project.prompts[12].id,draft:d('Archived')}]}),/selection/);
 const local={...project.prompts[0].draft,prompt:'Changed locally: {note}'};
 assert.equal(generationBatchPlan(project,{...input,drafts:[{promptId:promptIds[0],draft:local}]}).entries[0].draft.prompt,local.prompt);
});
test('all-active submission validates the full batch before any provider calls and preserves identities, values and composer',async t=>{
 const sent=[];const f=await fixture(t,async(_url,options)=>{sent.push(JSON.parse(options.body));return Response.json({id:'task-'+sent.length});});
 const promptIds=f.p.prompts.slice(0,12).map(p=>p.id),plan={allActive:true,promptIds,count:1,settings:{duration:5,resolution:'480p'}};
 const bad={...f.p.prompts[11].draft,variables:[]};
 assert.equal((await f.req(f.base+'/job-batches',{...plan,drafts:[{promptId:promptIds[11],draft:bad}]})).status,400);assert.equal(sent.length,0);assert.equal((await f.store.get(f.p.id)).jobs.length,0);
 const local={...f.p.prompts[0].draft,prompt:'Unsaved local instruction: {note}'};
 const result=await f.req(f.base+'/job-batches',{...plan,drafts:[{promptId:promptIds[0],draft:local}]});assert.equal(result.status,201);assert.equal(result.data.jobs.length,12);
 await wait(async()=>sent.length===12);assert.equal(new Set(result.data.jobs.map(j=>j.draft.promptId)).size,12);
 for(const j of result.data.jobs){assert.ok(promptIds.includes(j.draft.promptId));assert.equal(j.draft.duration,5);assert.equal(j.draft.resolution,'480p');assert.match(j.draft.submittedPrompt,j.draft.variables[0].value==='C4'?/C4/:/D4/);}
 assert.match(sent[0].content[0].text,/Unsaved local instruction/);assert.deepEqual((await f.store.get(f.p.id)).draft,f.p.draft);
});
test('selecting a different prompt runs that prompt without replacing the composer',async t=>{
 const sent=[];const f=await fixture(t,async(_url,options)=>{sent.push(JSON.parse(options.body));return Response.json({id:'other-prompt'});});
 const prompt=f.p.prompts[1];const result=await f.req(f.base+'/job-batches',{promptId:prompt.id,draft:f.p.draft,count:1,settings:{duration:6}});
 assert.equal(result.status,201);assert.equal(result.data.jobs[0].draft.promptId,prompt.id);assert.equal(result.data.jobs[0].draft.title,prompt.name);assert.match(sent[0].content[0].text,/D4/);assert.equal(result.data.jobs[0].draft.duration,6);assert.deepEqual((await f.store.get(f.p.id)).draft,f.p.draft);
});
test('confirmed provider failures automatically retry up to the selected limit and deduplicate across polling',async t=>{
 let submissions=0;const f=await fixture(t,async(_url,options)=>options.method==='POST'?Response.json({id:'attempt-'+(++submissions)}):Response.json({status:'failed',error:{message:'Test provider failure'}}),{generationRetryInterval:20,retryDelayMs:0});
 const first=await f.req(f.base+'/job-batches',{draft:d('Single'),count:1,retryOnError:true,maxRetries:2});assert.equal(first.status,201);
 const finished=await wait(async()=>{const p=await f.store.get(f.p.id);return p.jobs.length===3&&p.jobs.every(j=>j.status==='failed')?p:null;});
 assert.equal(submissions,3);assert.deepEqual(finished.jobs.map(j=>j.retryAttempt).sort(),[0,1,2]);assert.ok(finished.jobs.filter(j=>j.retryOfJobId).every(j=>j.retryPolicy.maxRetries===2));
 await new Promise(r=>setTimeout(r,100));assert.equal(submissions,3);assert.equal((await f.store.get(f.p.id)).jobs.length,3);
});
test('uncertain submissions, cancellations and download errors never create automatic duplicate submissions',async t=>{
 for(const kind of ['unknown','cancelled','download']){
  let submissions=0;const f=await fixture(t,async(url,options)=>{
   if(options.method==='POST'){submissions++;if(kind==='unknown')throw new Error('Connection lost');return Response.json({id:'source'});}
   if(String(url).includes('output.invalid'))throw new Error('Download interrupted');
   return Response.json(kind==='download'?{status:'succeeded',content:{video_url:'https://output.invalid/take.mp4'}}:{status:'cancelled'});
  },{generationRetryInterval:20,retryDelayMs:0});
  await f.req(f.base+'/job-batches',{draft:d(kind),count:1,retryOnError:true,maxRetries:2});
  const expected=kind==='unknown'?'submission_unknown':kind==='download'?'download_pending':'cancelled';await wait(async()=>(await f.store.get(f.p.id)).jobs[0].status===expected);
  await new Promise(r=>setTimeout(r,60));assert.equal(submissions,1,kind);assert.equal((await f.store.get(f.p.id)).jobs.length,1,kind);
 }
});

test('explicit rate-limit rejection is retryable but a server error remains an uncertain submission',async t=>{
 let submissions=0;const f=await fixture(t,async(_url,options)=>{
  if(options.method==='POST')return ++submissions===1?Response.json({error:{message:'Rate limited'}},{status:429}):Response.json({id:'retry-task'});
  return Response.json({status:'failed',error:{message:'Provider failed'}});
 },{generationRetryInterval:20,retryDelayMs:0});
 await f.req(f.base+'/job-batches',{draft:d('Limited'),retryOnError:true,maxRetries:1});
 await wait(async()=>{const p=await f.store.get(f.p.id);return p.jobs.length===2&&p.jobs.every(j=>j.status==='failed');});assert.equal(submissions,2);
 for(const status of [408,409,500]) {
  const unknown=await fixture(t,async()=>Response.json({error:{message:'Uncertain server response'}},{status}),{generationRetryInterval:20,retryDelayMs:0});
  await unknown.req(unknown.base+'/job-batches',{draft:d('Uncertain'),retryOnError:true,maxRetries:2});
  await wait(async()=>(await unknown.store.get(unknown.p.id)).jobs[0].status==='submission_unknown');await new Promise(r=>setTimeout(r,50));assert.equal((await unknown.store.get(unknown.p.id)).jobs.length,1);
 }
});

test('automatic retry monitoring resumes queued provider jobs after a server restart without duplicate attempts',async t=>{
 let submissions=0;const fetchImpl=async(_url,options)=>options.method==='POST'?Response.json({id:'attempt-'+(++submissions)}):Response.json({status:'failed'});
 const f=await fixture(t,fetchImpl,{generationRetryInterval:60000,retryDelayMs:0});
 await f.req(f.base+'/job-batches',{draft:d('Resume'),retryOnError:true,maxRetries:1});
 await wait(async()=>(await f.store.get(f.p.id)).jobs[0].status==='queued');await new Promise(r=>f.server.close(r));
 const resumed=createServer({dataDir:f.root,envFile:f.root+'/.env',apiKey:'mock',fetchImpl,generationRetryInterval:20,retryDelayMs:0});await new Promise(r=>resumed.listen(0,'127.0.0.1',r));f.servers.push(resumed);
 await wait(async()=>{const p=await f.store.get(f.p.id);return p.jobs.length===2&&p.jobs.every(j=>j.status==='failed');});
 await new Promise(r=>setTimeout(r,60));assert.equal(submissions,2);assert.equal((await f.store.get(f.p.id)).jobs.length,2);
});
test('all-active scope accepts checked subset and rejects empty, duplicate or inactive selections',()=>{
 const p=projectFixture(),active=p.prompts.slice(0,12),selected=active.slice(0,2).map(p=>p.id);
 const input={allActive:true,count:1,promptIds:active.map(p=>p.id),selectedPromptIds:selected};
 const plan=generationBatchPlan(p,input);assert.equal(plan.entries.length,2);assert.deepEqual(plan.entries.map(e=>e.draft.promptId),selected);
 for(const selectedPromptIds of [[],[selected[0],selected[0]],[p.prompts[12].id],['unknown']])assert.throws(()=>generationBatchPlan(p,{...input,selectedPromptIds}));
 assert.throws(()=>generationBatchPlan(p,{...input,promptIds:selected}),/Active prompts changed/);
 assert.throws(()=>generationBatchPlan(p,{...input,count:2}),/one request/);
});

test('sequence seeds are persisted per take and match provider payloads, with no uploads on overflow',async t=>{
 const sent=[];const f=await fixture(t,async(_url,options)=>{sent.push(JSON.parse(options.body));return Response.json({id:'seeded-'+sent.length});});
 const input={draft:d('Sequence'),count:3,settings:{seedMode:'sequence',seed:12345}};
 const result=await f.req(f.base+'/job-batches',input);assert.equal(result.status,201);
 await wait(async()=>sent.length===3);
 assert.deepEqual(result.data.jobs.map(j=>j.draft.seed),[12345,12346,12347]);
 assert.deepEqual(sent.map(p=>p.seed),[12345,12346,12347]);
 assert.deepEqual(result.data.jobs.map(j=>j.seedSelection.index),[0,1,2]);
 const stored=await f.store.get(f.p.id);
 assert.ok(stored.jobs.every(j=>j.seedSelection.seed===j.draft.seed));
 const bad=await f.req(f.base+'/job-batches',{...input,settings:{seedMode:'sequence',seed:4294967295}});
 assert.equal(bad.status,400);assert.match(bad.data.error,/exceeds/);assert.equal(sent.length,3);
});
test('random batches persist concrete seeds and automatic retries reuse them',async t=>{
 const sent=[];const f=await fixture(t,async(_url,options)=>options.method==='POST'?(sent.push(JSON.parse(options.body)),Response.json({id:'seeded-'+sent.length})):Response.json({status:'failed'}),{generationRetryInterval:20,retryDelayMs:0});
 await f.req(f.base+'/job-batches',{draft:d('Random'),count:1,retryOnError:true,maxRetries:1});
 const finished=await wait(async()=>{const p=await f.store.get(f.p.id);return p.jobs.length===2&&p.jobs.every(j=>j.status==='failed')?p:null;});
 assert.equal(sent.length,2);assert.equal(sent[0].seed,sent[1].seed);assert.ok(Number.isInteger(sent[0].seed)&&sent[0].seed>=0);
 assert.ok(finished.jobs.every(j=>j.draft.seed===sent[0].seed));
});
