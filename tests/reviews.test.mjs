import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { Store } from '../lib/store.mjs';
import { createServer } from '../server.mjs';
import { defaultDraft, validateDraft } from '../lib/domain.mjs';
import { instantiateTemplate } from '../public/variables.mjs';
import { criteriaFor, snapshotCriteria, validateCriteria, reviewPatch, reviewSummary, matchesReviewFilter } from '../public/reviews.mjs';
const criteria = [{id:'pitch',name:'Correct note',type:'binary',expected:'{note}',guidance:'Match {note} throughout.'},{id:'quality',name:'Vocal quality',type:'score',guidance:'1 = unusable; 5 = convincing'}];
const draft = () => ({ ...defaultDraft(), prompt:'Sing {note}', variables:[{name:'note',type:'text',required:true,value:'D4',defaultValue:'C4'}], reviewCriteria:structuredClone(criteria), sections:[], assetAliases:[], referenceMode:'asset-aliases' });
test('criteria validate and freeze variable values independently of future template edits', () => {
  const d = draft(), frozen=snapshotCriteria(criteria,d);
  assert.equal(frozen[0].expected,'D4'); assert.equal(frozen[0].guidance,'Match D4 throughout.');
  d.variables[0].value='E4'; criteria[0].name='Correct note'; assert.equal(frozen[0].expected,'D4');
  assert.deepEqual(validateDraft(d).reviewCriteria,validateCriteria(criteria));
  const version={id:crypto.randomUUID(),templateId:crypto.randomUUID(),name:'Voice',version:1,draft:d,referenceInputs:[]};
  assert.deepEqual(instantiateTemplate(version,'Voice D4',{note:'F4'}).reviewCriteria,d.reviewCriteria);
  for (const input of [[...criteria,criteria[0]],[{...criteria[0],type:'other'}],[{...criteria[0],name:''}],[{...criteria[0],guidance:5}]]) assert.throws(()=>validateCriteria(input));
});
test('binary and optional scores have distinct values, comments and explicit uncertain/unreviewed states', () => {
  const job={draft:draft(),reviewCriteria:snapshotCriteria(criteria,draft())};
  assert.equal(reviewSummary(job),'2 unreviewed');
  job.reviews={pitch:reviewPatch(job,{criterionId:'pitch',value:'fail',comment:'Sharp at the end.'})};
  job.reviews.quality=reviewPatch(job,{criterionId:'quality',value:4});
  assert.equal(reviewSummary(job),'1 failed · Vocal quality 4/5');
  assert.equal(matchesReviewFilter(job,'failed'),true);assert.equal(matchesReviewFilter(job,'criterion:pitch'),true);assert.equal(matchesReviewFilter(job,'unreviewed'),false);
  job.reviews.pitch=reviewPatch(job,{criterionId:'pitch',value:'uncertain'}); assert.equal(job.reviews.pitch.comment,'Sharp at the end.');
  assert.equal(reviewPatch(job,{criterionId:'quality',value:null}).value,null);
  for(const input of [{criterionId:'missing',value:'pass'},{criterionId:'pitch',value:4},{criterionId:'quality',value:'pass'},{criterionId:'quality',value:6},{criterionId:'quality',value:1.5},{criterionId:'pitch',comment:'x'.repeat(4001)}]) assert.throws(()=>reviewPatch(job,input));
});
async function fixture(t) {
  const root=await mkdtemp('/tmp/damage-reviews-');t.after(()=>rm(root,{recursive:true,force:true}));
  const store=new Store(root),server=createServer({dataDir:root,envFile:root+'/.env',apiKey:'mock',fetchImpl:async()=>Response.json({id:'mock-task'})});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
  const origin=`http://127.0.0.1:${server.address().port}`;
  const req=async(route,data,method='POST')=>{const r=await fetch(origin+route,{method,headers:{Origin:origin,'Content-Type':'application/json'},...(data===undefined?{}:{body:JSON.stringify(data)})});return {status:r.status,data:await r.json()};};
  const p=await store.create('Review checks'),template={id:crypto.randomUUID(),templateId:crypto.randomUUID(),version:1,name:'Singer',draft:draft(),referenceInputs:[],changeNotes:'Original'};
  template.draft.reviewCriteria=[];p.templates=[template];
  p.jobs=['C4','D4'].map((note,i)=>({id:crypto.randomUUID(),status:'succeeded',assetId:'old-video',notes:'Keep these notes',draft:{...draft(),reviewCriteria:[],title:note,variables:[{name:'note',type:'text',value:note,required:true}],templateSource:{templateId:template.templateId,versionId:template.id,name:'Singer',version:1}}}));
  p.jobs.push({id:crypto.randomUUID(),draft:{...draft(),templateSource:{templateId:crypto.randomUUID()}},status:'failed'});
  await store.save(p);return {store,p,template,req,base:`/api/projects/${p.id}`};
}
test('checklist revisions preserve template content; preview/apply is scoped, immutable, additive and rejects stale approval', async t => {
  const f=await fixture(t),route=`${f.base}/templates/${f.template.id}/review-criteria`;
  const updated=await f.req(route,{criteria});assert.equal(updated.status,201);assert.equal(updated.data.version,2);
  assert.equal(updated.data.draft.prompt,f.template.draft.prompt);assert.deepEqual(updated.data.referenceInputs,[]);
  assert.equal((await f.req(route,{criteria})).status,409);
  const input={templateVersionId:updated.data.id},before=await f.store.get(f.p.id),preview=await f.req(`${f.base}/review-checklists`,input);
  assert.equal(preview.data.items.length,2);assert.equal(preview.data.items[0].added[0].expected,'C4');assert.equal(preview.data.items[1].added[0].expected,'D4');
  assert.deepEqual((await f.store.get(f.p.id)).jobs,before.jobs);
  assert.equal((await f.req(`${f.base}/review-checklists`,{...input,dryRun:false,previewToken:'stale'})).status,409);
  assert.equal((await f.req(`${f.base}/review-checklists`,{...input,dryRun:false,previewToken:preview.data.previewToken})).data.applied,2);
  const jobRoute=`${f.base}/jobs/${f.p.jobs[0].id}/review`;
  assert.equal((await f.req(jobRoute,{criterionId:'pitch',value:'fail',comment:'Wrong note'},'PATCH')).status,200);
  const review=await f.req(jobRoute,undefined,'GET');assert.equal(review.data.criteria[0].expected,'C4');assert.equal(review.data.reviews.pitch.value,'fail');assert.equal(review.data.notes,'Keep these notes');
  assert.equal((await f.req(jobRoute,{criterionId:'quality',value:'pass'},'PATCH')).status,400);
  const v3=await f.req(`${f.base}/templates/${updated.data.id}/review-criteria`,{criteria:[{...criteria[0],expected:'Changed'},criteria[1],{id:'vowel',name:'Says ahh',type:'binary'}]});
  const next=await f.req(`${f.base}/review-checklists`,{templateVersionId:v3.data.id});assert.equal(next.data.items[0].added.length,1);
  await f.req(`${f.base}/review-checklists`,{templateVersionId:v3.data.id,dryRun:false,previewToken:next.data.previewToken});
  const saved=await f.store.get(f.p.id);assert.equal(saved.jobs[0].reviewCriteria[0].expected,'C4');assert.equal(saved.jobs[0].reviews.pitch.value,'fail');assert.deepEqual(saved.jobs[0].draft,before.jobs[0].draft);
  assert.equal(saved.templates.find(v=>v.id===f.template.id).draft.reviewCriteria.length,0);
});
test('new generations snapshot criteria and reruns start with fresh reviews', async t => {
  const f=await fixture(t),d=draft();
  const submitted=await f.req(`${f.base}/jobs`,d);assert.equal(submitted.status,201);assert.equal(submitted.data.reviewCriteria[0].expected,'D4');
  const p=await f.store.get(f.p.id),job=p.jobs[0];job.status='succeeded';job.assetId='video';job.reviews={pitch:{value:'fail',comment:'Original'}};job.notes='Old notes';await f.store.save(p);
  const retry=await f.req(`${f.base}/jobs/${job.id}/retry`,{});assert.equal(retry.status,201);assert.deepEqual(retry.data.reviewCriteria,job.reviewCriteria);assert.equal(retry.data.reviews,undefined);assert.equal(retry.data.notes,undefined);
  for(let n=0;n<50;n++){if((await f.store.get(f.p.id)).jobs.find(j=>j.id===retry.data.id).status==='queued') break; await new Promise(r=>setTimeout(r,5));}
  const original=(await f.store.get(f.p.id)).jobs.find(j=>j.id===job.id);assert.equal(original.reviews.pitch.value,'fail');
});
