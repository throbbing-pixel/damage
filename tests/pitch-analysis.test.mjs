import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {Store} from '../lib/store.mjs';
import {createServer} from '../server.mjs';
import {defaultDraft} from '../lib/domain.mjs';
import {pitchDefaults,resolvedPitchSettings,validatePitchSettings} from '../public/pitch-settings.mjs';
import {effectiveReview,reviewSummary,validateCriteria,reviewPatch} from '../public/reviews.mjs';
import {analyzePitch,pitchDependencies,pitchPlan} from '../lib/pitch-analysis.mjs';
const criteria=[{id:'pitch',name:'Correct note',type:'binary',evaluator:{...pitchDefaults}}];
const draft={...defaultDraft(),variables:[{name:'note',type:'text',value:'C4'}]};
const wait=async fn=>{for(let i=0;i<200;i++){const v=await fn();if(v)return v;await new Promise(r=>setTimeout(r,10));}assert.fail('Analysis did not finish');};
test('pitch settings resolve recorded note/octave, preserve evaluator config and reject invalid inputs',()=>{
 assert.equal(resolvedPitchSettings(pitchDefaults,draft).targetMidi,60);
 assert.equal(resolvedPitchSettings({...pitchDefaults,targetNote:'C#4 (277.18 Hz)'},draft).targetMidi,61);
 assert.equal(resolvedPitchSettings({...pitchDefaults,targetNote:'Bb3'},draft).targetMidi,58);
 assert.deepEqual(validateCriteria(criteria)[0].evaluator,pitchDefaults);
 for(const settings of [{end:0},{start:-1},{minimumVoicedPercent:0},{end:Infinity},{targetNote:'bad'},{targetNote:'C0'}]) assert.throws(()=>resolvedPitchSettings({...pitchDefaults,...settings},draft));
 assert.throws(()=>validatePitchSettings({...pitchDefaults,command:'arbitrary'}));
 assert.throws(()=>validateCriteria([{...criteria[0],type:'score'}]));
 const job={assetId:'asset',draft,reviewCriteria:criteria};const project={reviewCriteria:criteria};
 assert.equal(pitchPlan(project,job,'pitch').settings.targetMidi,60);
 assert.throws(()=>pitchPlan(project,job,'not-attached'));
});
test('automated pitch evidence is separate from manual ratings and participates in summaries',()=>{
 const job={assetId:'video',reviewCriteria:criteria,pitchAnalyses:[{id:'run',assetId:'video',criterionId:'pitch',status:'pass'}]};
 assert.equal(effectiveReview(job,'pitch').value,'pass');assert.equal(reviewSummary(job),'1 passed');
 job.reviews={pitch:reviewPatch(job,{criterionId:'pitch',comment:'Useful analysis'})};
 assert.equal(effectiveReview(job,'pitch').value,'pass');assert.equal(effectiveReview(job,'pitch').comment,'Useful analysis');
 job.reviews={pitch:{value:'fail',comment:'Manual override'}};
 assert.equal(effectiveReview(job,'pitch').value,'fail');assert.equal(job.pitchAnalyses[0].status,'pass');
});
function wav(hz,{silence=false,weakFundamental=false,seconds=4}={}) {
 const rate=16000,n=rate*seconds,buffer=Buffer.alloc(44+n*2);buffer.write('RIFF');buffer.writeUInt32LE(buffer.length-8,4);buffer.write('WAVEfmt ',8);buffer.writeUInt32LE(16,16);buffer.writeUInt16LE(1,20);buffer.writeUInt16LE(1,22);buffer.writeUInt32LE(rate,24);buffer.writeUInt32LE(rate*2,28);buffer.writeUInt16LE(2,32);buffer.writeUInt16LE(16,34);buffer.write('data',36);buffer.writeUInt32LE(n*2,40);
 for(let i=0;i<n;i++){const t=i/rate;const signal=weakFundamental?.07*Math.sin(2*Math.PI*hz*t)+.5*Math.sin(4*Math.PI*hz*t)+.06*Math.sin(6*Math.PI*hz*t):.5*Math.sin(2*Math.PI*hz*t);buffer.writeInt16LE(silence?0:Math.round(signal*32767),44+i*2);}return buffer;
}
test('real estimator measures exact pitch, rejects semitone/octave misses and treats silence/short audio as inconclusive',async t=>{
 const setup=await pitchDependencies();if(!setup.ready){t.skip('Set up Python/NumPy/FFmpeg for real estimator tests: '+setup.error);return;}
 const root=await mkdtemp('/tmp/damage-pitch-tones-');t.after(()=>rm(root,{recursive:true,force:true}));
 const settings=resolvedPitchSettings(pitchDefaults,draft);
 for(const [name,hz,options,expected] of [['C4',261.6256,{},'pass'],['Csharp4',277.1826,{},'fail'],['C5',523.2511,{},'fail'],['silent',261.6256,{silence:true},'inconclusive'],['harmonic',261.6256,{weakFundamental:true},'pass'],['short',261.6256,{seconds:.1},'inconclusive']]) {
  const file=root+'/'+name+'.wav';await writeFile(file,wav(hz,options));const report=await analyzePitch(file,settings);assert.equal(report.status,expected,name);if(expected==='pass')assert.ok(Math.abs(report.centsFromTarget)<3,name);
 }
 const invalid=root+'/invalid.mp4';await writeFile(invalid,'bad video');await assert.rejects(analyzePitch(invalid,settings),/ffmpeg|returned non-zero/);
});
async function fixture(t,runner,extra={}) {
 const root=await mkdtemp('/tmp/damage-pitch-api-');t.after(()=>rm(root,{recursive:true,force:true}));const store=new Store(root);
 const p=await store.create('Pitch tests');p.reviewCriteria=criteria;
 const asset=await store.addAsset(p,{name:'take.mp4',mime:'video/mp4',bytes:Buffer.from('fixture')});
 p.jobs=[{id:'job',status:'succeeded',assetId:asset.id,createdAt:new Date().toISOString(),draft,reviewCriteria:criteria,reviews:{pitch:{value:'fail',comment:'Keep this'}}}];await store.save(p);
 const server=createServer({dataDir:root,envFile:root+'/.env',pitchRunner:runner,fetchImpl:()=>assert.fail('No provider calls'),...extra});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));const origin='http://127.0.0.1:'+server.address().port;
 const req=async(route,data)=>{const r=await fetch(origin+route,{method:data?'POST':'GET',headers:{Origin:origin,'Content-Type':'application/json'},...(data?{body:JSON.stringify(data)}:{})});return {status:r.status,data:await r.json()};};return{store,p,root,req,base:'/api/projects/'+p.id};
}
test('pitch API queues without blocking edits, deduplicates pending work, saves reports and keeps manual results',async t=>{
 let release;const gate=new Promise(r=>release=r);let calls=0;
 const f=await fixture(t,async()=>{calls++;await gate;return {status:'pass',measuredNote:'C4',matchPercent:100,frames:[{hz:261.63}]};});
 const route=f.base+'/jobs/job/analyze-pitch',first=await f.req(route,{criterionId:'pitch'});assert.equal(first.status,202);
 const second=await f.req(route,{criterionId:'pitch'});assert.equal(second.data.id,first.data.id);
 const current=await f.store.get(f.p.id);current.name='Edited while running';await f.store.save(current);
 release();const saved=await wait(async()=>{const p=await f.store.get(f.p.id);return p.jobs[0].pitchAnalyses?.[0].status==='pass'?p:null;});
 assert.equal(calls,1);assert.equal(saved.name,'Edited while running');assert.equal(saved.jobs[0].reviews.pitch.value,'fail');
 const report=await f.req(f.base+'/jobs/job/pitch-analyses/'+first.data.id);assert.equal(report.status,200);assert.equal(report.data.frames.length,1);
 const rerun=await f.req(route,{criterionId:'pitch'});assert.notEqual(rerun.data.id,first.data.id);
 await wait(async()=> (await f.store.get(f.p.id)).jobs[0].pitchAnalyses[0].status==='pass');
 assert.equal((await f.store.get(f.p.id)).jobs[0].pitchAnalyses.length,2);
 assert.equal((await f.req(route,{criterionId:'missing'})).status,400);
 assert.equal((await f.req(route,{criterionId:'pitch',path:'/etc/passwd'})).status,400);
});
test('automatic checks run once per configuration',async t=>{
 let calls=0;const f=await fixture(t,async()=>{calls++;return {status:'fail',matchPercent:0};},{pitchScanInterval:30});
 const project=await f.store.get(f.p.id);project.reviewCriteria[0].evaluator.automatic=true;project.pitchAutomaticSince={pitch:'2000-01-01'};await f.store.save(project);
 await wait(async()=> (await f.store.get(f.p.id)).jobs[0].pitchAnalyses?.[0]?.status==='fail');
 await new Promise(r=>setTimeout(r,150));assert.equal(calls,1);
 const updated=await f.store.get(f.p.id);updated.reviewCriteria[0].evaluator.minimumMatchPercent=90;await f.store.save(updated);
 await wait(async()=>calls===2);await wait(async()=> (await f.store.get(f.p.id)).jobs[0].pitchAnalyses?.[0]?.status==='fail');
 assert.equal((await f.store.get(f.p.id)).jobs[0].pitchAnalyses.length,2);
});

test('interrupted manual analysis resumes using its existing ID and runner errors are persisted',async t=>{
 let calls=0;const f=await fixture(t,async()=>{calls++;throw new Error('Missing audio track');},{pitchScanInterval:30});
 const project=await f.store.get(f.p.id);
 project.jobs[0].pitchAnalyses=[{id:'interrupted-run',jobId:'job',criterionId:'pitch',assetId:project.jobs[0].assetId,status:'running',settings:resolvedPitchSettings(pitchDefaults,draft),createdAt:new Date().toISOString()}];await f.store.save(project);
 const saved=await wait(async()=>{const p=await f.store.get(f.p.id);return p.jobs[0].pitchAnalyses[0].status==='error'?p:null;});
 assert.equal(calls,1);assert.equal(saved.jobs[0].pitchAnalyses.length,1);assert.equal(saved.jobs[0].pitchAnalyses[0].id,'interrupted-run');assert.match(saved.jobs[0].pitchAnalyses[0].error,/audio/);assert.equal(saved.jobs[0].reviews.pitch.value,'fail');
});

test('automatic pitch failure fails overall only with the option enabled and preserves manual item overrides',async t=>{
 for(const [status,manual,expected] of [['fail',null,'fail'],['fail','pass',undefined],['pass',null,undefined],['inconclusive',null,undefined]]) {
  const f=await fixture(t,async()=>({status,matchPercent:status==='pass'?100:0}),{pitchScanInterval:30});
  const p=await f.store.get(f.p.id);p.reviewCriteria[0].failOverallOnFail=true;p.reviewCriteria[0].evaluator.automatic=true;p.pitchAutomaticSince={pitch:'2000-01-01'};p.jobs[0].reviews=manual?{pitch:{value:manual}}:{};await f.store.save(p);
  const saved=await wait(async()=>{const p=await f.store.get(f.p.id);return p.jobs[0].pitchAnalyses?.[0]?.status===status?p:null;});
  assert.equal(saved.jobs[0].overallReview,expected,`${status} / manual ${manual}`);
 }
});
