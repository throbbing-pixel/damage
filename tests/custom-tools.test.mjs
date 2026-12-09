import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {CustomTools} from '../lib/custom-tools.mjs';
import {validateCriteria,effectiveReview,generationNotes} from '../public/reviews.mjs';
async function fixture(t,fetchImpl){const root=await mkdtemp(path.join(os.tmpdir(),'damage-custom-tool-'));t.after(()=>rm(root,{recursive:true,force:true}));const tools=new CustomTools(root,fetchImpl);return {root,tools};}
const definition={name:'Vowel check',kind:'python',trusted:true,script:'import json,sys,os\nx=json.load(sys.stdin)\nprint(json.dumps({"status":"pass","summary":x["settings"]["target"],"details":{"bytes":os.path.getsize(x["mediaPath"]),"credential":os.environ.get("DAMAGE_TOOL_TEST_SECRET")}}))',settings:{target:'{note}'}};
function scope(tool){const c={id:'vowel',name:'Vowel',type:'binary',failOverallOnFail:true,evaluator:{id:tool.id,version:tool.version,automatic:false,settings:{}}},job={id:'take',assetId:'video',draft:{variables:[{name:'note',value:'C4'}]},reviewCriteria:[c]};return {project:{id:'project',reviewCriteria:[c]},job};}
test('registration is explicit; scripts are stored but not executed and secrets are not in the catalog',async t=>{
 const {tools}=await fixture(t);await assert.rejects(tools.save({...definition,trusted:false}),/Confirm/);
 const tool=await tools.save(definition);assert.equal(tool.kind,'python');assert.equal(tool.script,undefined);
 assert.equal((await tools.get(tool.id)).script,definition.script);assert.equal((await tools.list()).length,1);
 await assert.rejects(tools.save({...definition,kind:'http',url:'http://example.com/'}),/HTTPS/);
 await assert.rejects(tools.save({...definition,kind:'http',url:'https://user:pass@example.com/'}),/Credentials/);
});
test('Python checks resolve recorded variables, preserve reports and exclude API credential environment',async t=>{
 const {tools,root}=await fixture(t),tool=await tools.save(definition),{project,job}=scope(tool);validateCriteria(job.reviewCriteria);
 const plan=await tools.plan(project,job,'vowel');assert.equal(plan.settings.target,'C4');const file=path.join(root,'take.mp4');await writeFile(file,'test-video');
 process.env.DAMAGE_TOOL_TEST_SECRET='must not be inherited';t.after(()=>delete process.env.DAMAGE_TOOL_TEST_SECRET);
 const report=await tools.run(file,{...plan,projectId:project.id,jobId:job.id,criterionId:'vowel'});assert.equal(report.status,'pass');assert.equal(report.summary,'C4');assert.equal(report.details.bytes,10);assert.equal(report.details.credential,null);
 job.pitchAnalyses=[{...plan,...report,criterionId:'vowel',assetId:'video',createdAt:'today'}];assert.equal(effectiveReview(job,'vowel').value,'pass');assert.match(generationNotes(job)[0],/Vowel check.*pass/);
 job.draft.variables=[];await assert.rejects(tools.plan(project,job,'vowel'),/Missing recorded variable/);
 await tools.save({...definition,enabled:false},tool.id);await assert.rejects(tools.run(file,{...plan}),/changed or was disabled/);
});
test('HTTP checks send only selected media and protocol inputs; tokens stay private and redirects are disabled',async t=>{
 let received;const {tools,root}=await fixture(t,async(url,options)=>{received={url,options};return new Response(JSON.stringify({status:'fail',summary:'Background music detected',details:{confidence:.9}}));});
 const tool=await tools.save({...definition,kind:'http',url:'http://127.0.0.1:8000/check',token:'secret-token'});assert.equal(tool.token,undefined);assert.equal(tool.hasToken,true);const {project,job}=scope(tool),plan=await tools.plan(project,job,'vowel'),file=path.join(root,'take.mp4');await writeFile(file,'video');
 const report=await tools.run(file,{...plan,projectId:project.id,jobId:job.id,criterionId:'vowel'});assert.equal(report.status,'fail');assert.equal(received.options.redirect,'error');assert.equal(received.options.headers.Authorization,'Bearer secret-token');const input=JSON.parse(received.options.body.get('input'));assert.equal(input.settings.target,'C4');assert.equal(input.mediaPath,undefined);assert.equal(await received.options.body.get('media').text(),'video');assert(!JSON.stringify(await tools.list()).includes('secret-token'));
});
test('malformed service responses are analysis errors rather than fabricated review results',async t=>{
 const {tools,root}=await fixture(t,async()=>new Response(JSON.stringify({status:'banana'}))),tool=await tools.save({...definition,kind:'http',url:'https://example.com/check'}),{project,job}=scope(tool),plan=await tools.plan(project,job,'vowel'),file=path.join(root,'take.mp4');await writeFile(file,'video');await assert.rejects(tools.run(file,plan),/pass, fail or inconclusive/);
});
