import test from 'node:test';
import assert from 'node:assert/strict';
import { jobsForPrompt, upscaleState } from '../public/generations.mjs';
test('generations follow prompt IDs across renames, with a title fallback only for legacy jobs', () => {
  const jobs = [{id:'one',draft:{promptId:'a',title:'Old name'}},{id:'two',draft:{promptId:'b',title:'New name'}},{id:'legacy',draft:{title:'New name'}}];
  assert.deepEqual(jobsForPrompt(jobs,{promptId:'a',title:'New name'}).map(j=>j.id), ['one','legacy']);
  assert.deepEqual(jobsForPrompt(jobs,null),[]);
});
test('upscale badges require a related final, and distinguish pending from completed', () => {
  const source={id:'draft',draft:{resolution:'480p'}};
  const final={id:'final',sourceDraftJobId:'draft',status:'queued',draft:{resolution:'1080p'}};
  assert.equal(upscaleState(source,[source,final]),'1080p rendering');
  final.status='failed'; assert.equal(upscaleState(source,[source,final]),'');
  final.status='succeeded'; final.assetId='output';
  assert.equal(upscaleState(source,[source,final]),'Upscaled to 1080p');
  assert.equal(upscaleState(final,[source,final]),'1080p final');
  assert.equal(upscaleState(source,[source,{...final,sourceDraftJobId:'different'}]),'');
});
test('project scope includes every prompt and legacy take, then restores prompt filtering without mutating jobs', () => {
  const jobs = [{ id: 'a', draft: { promptId: 'one', title: 'One' } }, { id: 'b', draft: { promptId: 'two', title: 'Two' } }, { id: 'old', draft: { title: 'Older prompt' } }];
  const prompt = { promptId: 'one', title: 'One' };
  assert.deepEqual(jobsForPrompt(jobs, prompt).map(j => j.id), ['a']);
  assert.deepEqual(jobsForPrompt(jobs, prompt, { allProject: true }), jobs);
  assert.deepEqual(jobsForPrompt(jobs, null, { allProject: true }), jobs);
  assert.deepEqual(jobsForPrompt(jobs, prompt, { allProject: false }).map(j => j.id), ['a']);
  assert.notEqual(jobsForPrompt(jobs, prompt, { allProject: true }), jobs);
  assert.equal(jobs.length, 3);
});
test('takes are subdued after leaving their viewing visit, favorites stay prominent, and errors remain subdued', async () => {
  const { takeIsDimmed, canRetryTake, takeRetryStatus } = await import('../public/generations.mjs');
  const job = { id:'take',status:'succeeded',assetId:'video',watchedAt:'now' };
  assert.equal(takeIsDimmed(job,new Set(['take'])),false);
  assert.equal(takeIsDimmed(job,new Set()),true);
  assert.equal(takeIsDimmed({...job,favorite:true}),false);
  assert.equal(takeIsDimmed({...job,watchedAt:null}),false);
  assert.equal(takeIsDimmed({...job,favorite:true,error:'Broken'}),true);
  const failed = {id:'failed',status:'failed',error:'Rejected'};
  assert.equal(canRetryTake(failed),true); assert.equal(takeIsDimmed(failed),true);
  assert.equal(canRetryTake({...failed,retryJobId:'retry'}),false);
  assert.equal(canRetryTake({...failed,status:'running'}),false);
  assert.equal(canRetryTake({...failed,assetId:'video'}),false);
  assert.equal(canRetryTake({...job,status:'succeeded'}),true);
  assert.equal(canRetryTake({...job,status:'succeeded',retryJobId:'rerun'}),false);
  assert.equal(takeRetryStatus(failed,[],true),'Retrying');
  const source = {...failed,retryJobId:'retry'}, retry = {id:'retry',status:'queued'};
  assert.equal(takeRetryStatus(source,[retry]),'Retrying');
  assert.equal(takeRetryStatus(source,[{...retry,status:'succeeded'}]),'Retried');
  assert.equal(takeRetryStatus(source,[{...retry,status:'failed'}]),'Retry failed');
  assert.equal(takeRetryStatus(source,[{...retry,status:'submission_unknown'}]),'Retry unconfirmed');
});

test('generation inspection uses the exact submitted text and expands older snapshots without editing them', async () => {
  const { generationPrompt } = await import('../public/generations.mjs');
  const draft = { submittedPrompt: 'EXACT\n@image1 final', resolvedPrompt: 'Earlier text', sections: [] };
  assert.deepEqual(generationPrompt(draft), {text: 'EXACT\n@image1 final', exact: true});
  assert.deepEqual(generationPrompt({resolvedPrompt:'Saved full text'}), {text:'Saved full text',exact:false});
  const old = {sections:[{title:'SOUND',text:'Sing {note}.'}],variables:[{name:'note',type:'text',required:true,value:'D4'}]};
  assert.equal(generationPrompt(old).text, 'SOUND\nSing D4.');
  assert.equal(old.sections[0].text, 'Sing {note}.');
});
