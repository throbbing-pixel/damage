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
  assert.deepEqual(instantiateTemplate(version,'Voice D4',{note:'F4'}).reviewCriteria,[]);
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
  p.jobs.push({id:crypto.randomUUID(),draft:{...draft(),reviewCriteria:[],templateSource:{templateId:crypto.randomUUID()}},status:'failed'});
  await store.save(p);return {store,p,template,req,base:`/api/projects/${p.id}`};
}
test('project checklist saves independently; application preserves results, drafts and templates', async t => {
  const f=await fixture(t), route=`${f.base}/review-checklist`;
  const before=await f.store.get(f.p.id);
  const updated=await f.req(route,{criteria},'PATCH'); assert.equal(updated.status,200);
  assert.deepEqual((await f.req(route,undefined,'GET')).data.criteria,validateCriteria(criteria));
  assert.deepEqual((await f.store.get(f.p.id)).templates,before.templates);
  const preview=await f.req(`${f.base}/review-checklists`,{});
  assert.equal(preview.data.items.length,3); assert.equal(preview.data.items[0].added[0].expected,'C4'); assert.equal(preview.data.items[1].added[0].expected,'D4');
  assert.deepEqual((await f.store.get(f.p.id)).jobs,before.jobs);
  assert.equal((await f.req(`${f.base}/review-checklists`,{dryRun:false,previewToken:'stale'})).status,409);
  assert.equal((await f.req(`${f.base}/review-checklists`,{dryRun:false,previewToken:preview.data.previewToken})).data.applied,3);
  const jobRoute=`${f.base}/jobs/${f.p.jobs[0].id}/review`;
  await f.req(jobRoute,{criterionId:'pitch',value:'fail',comment:'Wrong note'},'PATCH');
  await f.req(route,{criteria:[{...criteria[0],expected:'Changed'},criteria[1],{id:'vowel',name:'Says ahh',type:'binary'}]},'PATCH');
  const next=await f.req(`${f.base}/review-checklists`,{}); assert.equal(next.data.items[0].added.length,1);
  await f.req(`${f.base}/review-checklists`,{dryRun:false,previewToken:next.data.previewToken});
  const saved=await f.store.get(f.p.id); assert.equal(saved.jobs[0].reviewCriteria[0].expected,'C4'); assert.equal(saved.jobs[0].reviews.pitch.value,'fail'); assert.deepEqual(saved.jobs[0].draft,before.jobs[0].draft);
  assert.deepEqual(saved.templates,before.templates);
  const newTemplate=await f.req(`${f.base}/templates`,{name:'Independent template',draft:draft()});
  assert.equal(newTemplate.status,201); assert.deepEqual(newTemplate.data.draft.reviewCriteria,[]);
  assert.deepEqual((await f.store.get(f.p.id)).reviewCriteria,saved.reviewCriteria);
  assert.equal((await f.req(`${f.base}/templates/${f.template.id}/review-criteria`,{criteria})).status,410);
});
test('new generations snapshot criteria and reruns start with fresh reviews', async t => {
  const f=await fixture(t),d=draft();
  await f.req(`${f.base}/review-checklist`,{criteria},'PATCH');
  d.reviewCriteria=[{id:'ignored',name:'Old template checklist',type:'binary'}];
  const submitted=await f.req(`${f.base}/jobs`,d);assert.equal(submitted.status,201);assert.equal(submitted.data.reviewCriteria[0].expected,'D4');
  const p=await f.store.get(f.p.id),job=p.jobs[0];job.status='succeeded';job.assetId='video';job.reviews={pitch:{value:'fail',comment:'Original'}};job.notes='Old notes';await f.store.save(p);
  await f.req(`${f.base}/review-checklist`,{criteria:[{id:'current',name:'Current generation check',type:'binary'}]},'PATCH');
  const retry=await f.req(`${f.base}/jobs/${job.id}/retry`,{});assert.equal(retry.status,201);assert.equal(retry.data.reviewCriteria[0].id,'current');assert.equal(retry.data.reviews,undefined);assert.equal(retry.data.notes,undefined);
  for(let n=0;n<50;n++){if((await f.store.get(f.p.id)).jobs.find(j=>j.id===retry.data.id).status==='queued') break; await new Promise(r=>setTimeout(r,5));}
  const original=(await f.store.get(f.p.id)).jobs.find(j=>j.id===job.id);assert.equal(original.reviews.pitch.value,'fail');
});

test('legacy checklists seed project settings without rewriting templates, and empty project checklists override legacy ones', async () => {
  const { projectReviewCriteria } = await import('../lib/review-checklists.mjs');
  const older = { id: 'old', version: 6, createdAt: '2026-10-20', draft: { reviewCriteria: criteria } };
  const newer = { id: 'new', version: 12, createdAt: '2026-10-21', deletedAt: '2026-10-21', draft: { reviewCriteria: [{id:'vowel',name:'Says ahh',type:'binary'}] } };
  const project = { templates: [older, newer], jobs: [] }, original = structuredClone(project);
  assert.equal(projectReviewCriteria(project)[0].id, 'vowel');
  assert.deepEqual(project, original);
  project.reviewCriteria = [];
  assert.deepEqual(projectReviewCriteria(project), []);
});

test('checklist can apply to only the selected generation and preview tokens bind that scope', async t => {
  const f=await fixture(t);
  await f.req(`${f.base}/review-checklist`,{criteria},'PATCH');
  const original=await f.store.get(f.p.id), jobId=f.p.jobs[0].id;
  const route=`${f.base}/review-checklists`, preview=await f.req(route,{jobId});
  assert.equal(preview.data.items.length,1); assert.equal(preview.data.items[0].jobId,jobId);
  assert.equal((await f.req(route,{dryRun:false,previewToken:preview.data.previewToken})).status,409);
  const applied=await f.req(route,{jobId,dryRun:false,previewToken:preview.data.previewToken});
  assert.equal(applied.status,200); assert.equal(applied.data.applied,1);
  const saved=await f.store.get(f.p.id);
  assert.equal(saved.jobs[0].reviewCriteria.length,2);
  assert.deepEqual(saved.jobs.slice(1),original.jobs.slice(1));
  assert.deepEqual(saved.jobs[0].draft,original.jobs[0].draft);
  assert.equal((await f.req(route,{jobId:'another-project-generation'})).status,404);
  assert.equal((await f.req(route,{jobId:[]})).status,400);
});

test('overall result persists independently, can be cleared, and rejects invalid values', async t => {
  const f=await fixture(t), path=`${f.base}/jobs/${f.p.jobs[0].id}`;
  const saved=await f.req(path,{overallReview:'pass'},'PATCH');assert.equal(saved.status,200);assert.equal(saved.data.overallReview,'pass');assert.equal(saved.data.notes,'Keep these notes');
  const review=await f.req(path+'/review',undefined,'GET');assert.equal(review.data.overallReview,'pass');
  assert.equal((await f.req(path,{overallReview:'maybe'},'PATCH')).status,400);
  assert.equal((await f.req(path,{overallReview:null},'PATCH')).data.overallReview,null);
  assert.equal((await f.store.get(f.p.id)).jobs[0].overallReview,null);
});
test('unified notes expose prior comments and automatic pitch evidence without modifying user notes', async () => {
  const { generationNotes } = await import('../public/reviews.mjs');
  const job={notes:'My note',reviewCriteria:criteria,reviews:{pitch:{comment:'A little sharp'}},pitchAnalyses:[{id:'run',status:'fail',targetNote:'C4',measuredNote:'D4',matchPercent:12,voicedCoveragePercent:90,reason:'Sufficient evidence'}]};
  const notes=generationNotes(job).join('\n');assert.match(notes,/A little sharp/);assert.match(notes,/12% match/);assert.match(notes,/Measured: D4/);assert.match(notes,/Sufficient evidence/);assert.equal(job.notes,'My note');
});

test('review digest names passed, failed, scored and pending checks including automated evidence', async () => {
  const { reviewDigest } = await import('../public/reviews.mjs');
  const job={assetId:'video',reviewCriteria:[{id:'a',name:'Pitch',type:'binary'},{id:'b',name:'Vowel',type:'binary'},{id:'c',name:'Quality',type:'score'},{id:'d',name:'Timing',type:'binary'}],reviews:{b:{value:'pass'},c:{value:3},d:{value:'uncertain'}},pitchAnalyses:[{criterionId:'a',assetId:'video',status:'fail'}]};
  assert.deepEqual(reviewDigest(job),{pass:['Vowel'],fail:['Pitch (automatic)'],scores:['Quality: 3/5'],pending:['Timing (can’t tell)']});
});

test('failed-review reruns capture the reason, retain the batch, and replay without duplication', async t => {
  const f=await fixture(t), p=await f.store.get(f.p.id), source=p.jobs[0];
  source.overallReview='fail';source.batchId='review-batch';source.notes='Wrong vowel at opening';source.reviewCriteria=criteria;source.reviews={pitch:{value:'fail',comment:'Sharp'}};await f.store.save(p);
  const path=`${f.base}/jobs/${source.id}/retry`;
  const result=await f.req(path,{reviewRetry:true});assert.equal(result.status,201);assert.equal(result.data.batchId,'review-batch');assert.match(result.data.retryReason,/Wrong vowel at opening/);assert.match(result.data.retryReason,/Correct note/);assert.equal(result.data.overallReview,undefined);
  const again=await f.req(path,{reviewRetry:true});assert.equal(again.data.id,result.data.id);
  const invalid=await f.req(`${f.base}/jobs/${p.jobs[1].id}/retry`,{reviewRetry:true});assert.equal(invalid.status,409);
  for(let i=0;i<30;i++){const latest=await f.store.get(p.id);if(latest.jobs.find(j=>j.id===result.data.id)?.status!=='submitting')break;await new Promise(r=>setTimeout(r,10));}
});

test('configured checklist failures set overall fail without auto-passing or treating uncertain as fail', async () => {
  const { applyReviewFailure } = await import('../lib/review-checklists.mjs');
  const criterion={id:'pitch',name:'Correct note',type:'binary',failOverallOnFail:true};
  const project={reviewCriteria:[criterion]}, job={reviewCriteria:[criterion],reviews:{pitch:{value:'fail'}}};
  assert.equal(applyReviewFailure(project,job,'pitch'),true);assert.equal(job.overallReview,'fail');assert.equal(job.overallReviewReason,'Correct note');assert.equal(job.overallReviewSource,'checklist');
  job.overallReview='pass';job.reviews.pitch.value='uncertain';assert.equal(applyReviewFailure(project,job,'pitch'),false);assert.equal(job.overallReview,'pass');
  project.reviewCriteria[0].failOverallOnFail=false;job.reviews.pitch.value='fail';assert.equal(applyReviewFailure(project,job,'pitch'),false);
  assert.throws(()=>validateCriteria([{...criterion,failOverallOnFail:'yes'}]));
  assert.throws(()=>validateCriteria([{...criterion,type:'score',failOverallOnFail:true}]));
});

test('manual checklist Fail applies configured overall failure and permits a later explicit overall override', async t => {
  const f=await fixture(t), p=await f.store.get(f.p.id), job=p.jobs[0];
  p.reviewCriteria=[{...criteria[0],failOverallOnFail:true}];job.reviewCriteria=structuredClone(p.reviewCriteria);await f.store.save(p);
  const path=`${f.base}/jobs/${job.id}`;
  const failed=await f.req(path+'/review',{criterionId:'pitch',value:'fail'},'PATCH');assert.equal(failed.data.overallReview,'fail');assert.equal(failed.data.overallReviewSource,'checklist');
  const overridden=await f.req(path,{overallReview:'pass'},'PATCH');assert.equal(overridden.data.overallReview,'pass');assert.equal(overridden.data.overallReviewSource,'manual');assert.equal(overridden.data.overallReviewReason,undefined);
});

test('binary defaults are frozen starting values and never overwrite manual or automated results', async () => {
  const {effectiveReview}=await import('../public/reviews.mjs');
  const list=[{id:'a',name:'Says ahh',type:'binary',defaultValue:'pass'},{id:'b',name:'Correct performance',type:'binary',defaultValue:'fail'}];
  const job={draft:{variables:[]},assetId:'video',reviewCriteria:snapshotCriteria(list,{variables:[]})};
  list[0].defaultValue='fail';
  assert.equal(effectiveReview(job,'a').value,'pass');assert.equal(effectiveReview(job,'a').defaulted,true);
  assert.equal(effectiveReview(job,'b').value,'fail');
  job.reviews={a:{value:'fail',comment:'Wrong vowel'},b:{value:null}};
  assert.equal(effectiveReview(job,'a').value,'fail');assert.equal(effectiveReview(job,'b').value,null);
  delete job.reviews.a;
  job.pitchAnalyses=[{criterionId:'a',assetId:'video',status:'fail'}];
  assert.equal(effectiveReview(job,'a').automated,true);assert.equal(effectiveReview(job,'a').value,'fail');
  job.pitchAnalyses=[{criterionId:'a',assetId:'video',status:'running'}];
  assert.equal(effectiveReview(job,'a').value,undefined);
  for(const c of [{...list[0],defaultValue:'uncertain'},{...list[0],type:'score'}]) assert.throws(()=>validateCriteria([c]));
});

test('quick rating changes preserve legacy results that have no comment field', () => {
  const job={reviewCriteria:[{id:'quality',name:'Quality',type:'score'}],reviews:{quality:{value:4}}};
  assert.deepEqual(reviewPatch(job,{criterionId:'quality',value:3}).comment,'');
  assert.equal(reviewPatch(job,{criterionId:'quality',value:null}).value,null);
});


test('pitch summaries distinguish note, octave and exact pitch for the two C5 outcomes', async () => {
  const {pitchAnalysisSummary} = await import('../public/reviews.mjs');
  const run={status:'fail',settings:{targetNote:'C4',minimumMatchPercent:80},measuredNote:'C5',measuredHz:537.04,matchPercent:0,noteMatchPercent:52,octaveMatchPercent:0,voicedCoveragePercent:93.3};
  const first=pitchAnalysisSummary(run);
  assert.match(first,/Target: C4 · Measured: C5/);
  assert.match(first,/Note \(ignoring octave\): Fail — 52% match/);
  assert.match(first,/Octave: Fail — 0% match/);
  assert.match(first,/Exact pitch \(note \+ octave\): Fail — 0% match/);
  assert.match(first,/Required match: 80% · Voiced coverage: 93.3%/);
  const second=pitchAnalysisSummary({...run,noteMatchPercent:91.7});
  assert.match(second,/Note \(ignoring octave\): Pass — 91.7% match/);
  assert.match(second,/Octave: Fail/);
});

test('pitch summaries do not claim a pass with inconclusive or missing historical evidence', async () => {
  const {pitchAnalysisSummary} = await import('../public/reviews.mjs');
  assert.match(pitchAnalysisSummary({status:'inconclusive',settings:{targetNote:'C4'},noteMatchPercent:100}),/Note \(ignoring octave\): Can’t tell — 100% match/);
  assert.match(pitchAnalysisSummary({status:'pass',matchPercent:100}),/Note \(ignoring octave\): Can’t tell — match not recorded/);
  assert.match(pitchAnalysisSummary({status:'error',error:'Decoder failed'}),/Decoder failed/);
});


test('generation archives roll back visible results without losing evidence and restore once', async t => {
  const f=await fixture(t), before=await f.store.get(f.p.id), route=`${f.base}/job-archives`;
  const ids=before.jobs.slice(0,2).map(j=>j.id);
  assert.equal((await f.req(route,{jobIds:[ids[0],'missing'],reason:'Wrong guide'})).status,404);
  assert.deepEqual((await f.store.get(f.p.id)).jobs,before.jobs);
  assert.equal((await f.req(route,{jobIds:ids,reason:''})).status,400);
  const result=await f.req(route,{jobIds:ids,reason:'D4 target accidentally used C4 guide'});
  assert.equal(result.status,201);assert.equal(result.data.archived,2);
  const after=await f.store.get(f.p.id);
  assert.deepEqual(after.jobs,before.jobs.slice(2));
  assert.deepEqual(after.jobArchives[0].jobs,before.jobs.slice(0,2));
  assert.deepEqual(after.assets,before.assets);assert.deepEqual(after.templates,before.templates);
  const restored=await f.req(`${route}/${result.data.id}/restore`,{});
  assert.equal(restored.status,200);
  assert.equal((await f.req(`${route}/${result.data.id}/restore`,{})).status,200);
  assert.deepEqual((await f.store.get(f.p.id)).jobs.sort((a,b)=>a.id.localeCompare(b.id)),[...before.jobs].sort((a,b)=>a.id.localeCompare(b.id)));
});

test('generation archives reject pending work before mutating the project', async t => {
  const f=await fixture(t), p=await f.store.get(f.p.id);
  p.jobs[0].status='running';await f.store.save(p);
  assert.equal((await f.req(`${f.base}/job-archives`,{jobIds:[p.jobs[0].id],reason:'Rollback'})).status,409);
  assert.deepEqual((await f.store.get(f.p.id)).jobs,p.jobs);
});
