import test from 'node:test';
import assert from 'node:assert/strict';
import { jobsForPrompt, jobsForActivePrompts, upscaleState } from '../public/generations.mjs';
test('active prompt generations exclude archived, deleted and missing prompts while retaining renamed snapshots', () => {
  const prompts = [{id:'active',name:'New name'},{id:'archived',name:'Archived',archivedAt:'now'},{id:'deleted',name:'Deleted',deletedAt:'now'}];
  const jobs = [
    {id:'renamed',draft:{promptId:'active',title:'Old name'}},
    {id:'archived',draft:{promptId:'archived',title:'New name'}},
    {id:'deleted',draft:{promptId:'deleted',title:'Deleted'}},
    {id:'missing',draft:{promptId:'missing',title:'New name'}},
    {id:'legacy-active',draft:{title:'New name'}},
    {id:'legacy-archived',draft:{title:'Archived'}}
  ];
  assert.deepEqual(jobsForActivePrompts(jobs,prompts).map(j=>j.id),['renamed','legacy-active']);
  assert.deepEqual(jobsForActivePrompts(jobs,[]),[]);
  assert.equal(jobs.length,6);
});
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

test('new iteration preserves pinned input versions and variables without modifying the take', async () => {
  const { draftFromTake } = await import('../public/generations.mjs');
  const job = { draft: { promptId: 'original', title: 'Shot', submittedPrompt: 'Executed text', resolvedPrompt: 'Resolved text', seed: 12, variables: [{ name: 'note', value: 'C4' }], reviewCriteria: [{ id: 'pitch', expected: '{note}' }], assetAliases: [{ id: 'voice', source: 'element', assetId: 'media-v2', elementId: 'voice-library', elementVersionId: 'version-2', bindingId: 'binding', elementLinked: true, elementSyncPending: true }], sections: [{ id: 'section', text: 'Use @voice on {note}', elementBindingId: 'binding', elementLinked: true }] } };
  const before = structuredClone(job), draft = draftFromTake(job);
  assert.deepEqual(job, before);
  assert.equal(draft.promptId, null);
  assert.equal(draft.submittedPrompt, undefined);
  assert.equal(draft.resolvedPrompt, undefined);
  assert.equal(draft.assetAliases[0].elementVersionId, 'version-2');
  assert.equal(draft.assetAliases[0].assetId, 'media-v2');
  assert.equal(draft.assetAliases[0].elementLinked, false);
  assert.equal(draft.assetAliases[0].elementSyncPending, undefined);
  assert.equal(draft.sections[0].elementLinked, false);
  assert.deepEqual(draft.variables, before.draft.variables);
  assert.equal(draft.seed, 12);
  draft.sections[0].text = 'Different performance';
  assert.equal(job.draft.sections[0].text, 'Use @voice on {note}');
});

test('loading a take for its original prompt restores recorded inputs without advancing to current saved content', async () => {
  const { draftFromTake } = await import('../public/generations.mjs');
  const { reconcilePromptRecord } = await import('../public/prompt-drafts.mjs');
  const { fingerprint } = await import('../public/prompt-state.mjs');
  const job = { id:'old-take', draft:{promptId:'prompt',title:'Original title',prompt:'',referenceMode:'asset-aliases',sections:[{id:'s',title:'PITCH',text:'Sing {note} using @pitch.',elementBindingId:'binding',elementLinked:true}],variables:[{name:'note',type:'text',required:true,value:'B3',defaultValue:'B3'}],assetAliases:[{id:'pitch',source:'element',assetId:'old-media',elementId:'element',elementVersionId:'version-1',bindingId:'binding',elementLinked:true,elementSyncPending:true}],templateSource:{templateId:'template',versionId:'old',version:1,name:'Singer'},provider:'modelark',model:'dreamina-seedance-2-5-260628',duration:4,resolution:'480p',ratio:'9:16',audio:true,seed:19,submittedPrompt:'Sing B3 using @Audio 1.',resolvedPrompt:'Sing B3 using @pitch.'} };
  const before=structuredClone(job), restored=draftFromTake(job,{promptId:job.draft.promptId});
  assert.equal(restored.promptId,'prompt');assert.deepEqual(restored.variables,job.draft.variables);assert.deepEqual(restored.templateSource,job.draft.templateSource);
  for(const key of ['provider','model','duration','resolution','ratio','audio','seed'])assert.equal(restored[key],job.draft[key]);
  assert.equal(restored.assetAliases[0].assetId,'old-media');assert.equal(restored.assetAliases[0].elementVersionId,'version-1');assert.equal(restored.assetAliases[0].elementSyncPending,undefined);assert.equal(restored.assetAliases[0].elementLinked,false);assert.equal(restored.sections[0].elementLinked,false);
  const record={draft:restored,baseline:fingerprint(restored),dirty:false,history:true,explicitHistory:true};
  const current={id:'prompt',name:'Renamed title',draftUpdatedAt:'2026-10-27',draft:{...restored,sections:[{id:'new',title:'New',text:'Different wording'}],variables:[{name:'note',value:'B4'}],templateSource:{...restored.templateSource,version:2,versionId:'new'}}};
  assert.equal(reconcilePromptRecord(record,current),record);assert.equal(record.draft.title,'Original title');assert.equal(record.draft.variables[0].value,'B3');
  restored.sections[0].text='Local iteration';assert.deepEqual(job,before);
});

test('selected take survives new arrivals and falls back when filtered out', async () => {
  const { selectedTakeId, takeNumber } = await import('../public/generations.mjs');
  const old = { id: 'a', createdAt: '2026-01-01', draft: { promptId: 'p' } };
  const next = { id: 'b', createdAt: '2026-01-02', draft: { promptId: 'p' } };
  const other = { id: 'c', createdAt: '2025-01-01', draft: { promptId: 'q' } };
  assert.equal(selectedTakeId([next, old], 'a'), 'a');
  assert.equal(selectedTakeId([next], 'a'), 'b');
  assert.equal(selectedTakeId([], 'a'), null);
  assert.equal(takeNumber(old, [next, other, old]), 1);
  assert.equal(takeNumber(next, [next, other, old]), 2);
});

test('unfinished takes are muted and status tones distinguish progress and outcomes', async () => {
  const { takeIsDimmed, takeStatusTone } = await import('../public/generations.mjs');
  for (const status of ['submitting', 'queued', 'running']) {
    assert.equal(takeIsDimmed({status}), true);
    assert.equal(takeStatusTone({status}), 'info');
  }
  assert.equal(takeStatusTone({status:'succeeded'}),'success');
  assert.equal(takeStatusTone({status:'failed'}),'danger');
  assert.equal(takeStatusTone({status:'submission_unknown'}),'warning');
  assert.equal(takeStatusTone({status:'cancelled'}),'neutral');
  assert.equal(takeStatusTone({status:'failed'},'Retrying (1/2)'),'info');
  assert.equal(takeStatusTone({status:'failed'},'Retried'),'success');
  assert.equal(takeStatusTone({status:'failed'},'Retry scheduled'),'warning');
  assert.equal(takeStatusTone({status:'failed'},'Retry limit reached'),'danger');
});

test('generation groups retain batch identity across retries and count explicit overall reviews separately from errors', async () => {
  const { generationGroups } = await import('../public/generations.mjs');
  const jobs = [
    {id:'old',batchId:'old-batch',createdAt:'2026-01-01',status:'failed',overallReview:'fail'},
    {id:'new',batchId:'new-batch',createdAt:'2026-01-02',status:'running'},
    {id:'retry',retryOfJobId:'old',createdAt:'2026-01-03',status:'succeeded',overallReview:'pass'},
    {id:'legacy',createdAt:'2025-01-01',status:'succeeded'}
  ];
  const groups = generationGroups(jobs);
  assert.deepEqual(groups.map(g=>g.id),['new-batch','old-batch','earlier-takes']);
  assert.equal(groups[0].running,1);assert.equal(groups[1].passed,1);assert.equal(groups[1].failed,1);assert.equal(groups[1].errors,1);
  assert.equal(generationGroups([jobs[2]],jobs)[0].id,'old-batch');
});

test('review batch reruns target only failed leaf attempts and preserve attempt numbers', async () => {
  const { reviewRetryCandidates, takeAttempt } = await import('../public/generations.mjs');
  const first={id:'one',overallReview:'fail',status:'succeeded',retryJobId:'two'}, second={id:'two',retryOfJobId:'one',overallReview:'fail',status:'succeeded'};
  const jobs=[first,second,{id:'pass',overallReview:'pass',status:'succeeded'},{id:'running',overallReview:'fail',status:'running'}];
  assert.deepEqual(reviewRetryCandidates(jobs).map(j=>j.id),['two']);
  assert.equal(takeAttempt(first,jobs),1);assert.equal(takeAttempt(second,jobs),2);
  assert.deepEqual(reviewRetryCandidates([first],jobs),[]);
});

test('batch take numbering and previous counts stay within the same prompt and batch', async () => {
  const { batchTakeSummary, batchSettings } = await import('../public/generations.mjs');
  const draft={promptId:'prompt',title:'Voice',duration:4,resolution:'480p'};
  const jobs=[{id:'old',batchId:'old',draft,createdAt:'2025',status:'succeeded',overallReview:'pass'},
    {id:'one',batchId:'current',draft,createdAt:'2026-01',status:'succeeded',overallReview:'fail'},
    {id:'other',batchId:'current',draft:{...draft,promptId:'other'},createdAt:'2026-02',status:'succeeded',overallReview:'pass'},
    {id:'two',batchId:'current',draft,createdAt:'2026-03',status:'failed'},
    {id:'three',batchId:'current',draft,createdAt:'2026-04',status:'succeeded'}];
  assert.deepEqual(batchTakeSummary(jobs[4],jobs),{number:3,generated:1,reviewed:0,reviewFailed:1,errors:1});
  assert.equal(batchSettings(jobs),'4s - 480p');
  assert.match(batchSettings([...jobs,{draft:{duration:5,resolution:'1080p'}}]),/^Mixed:/);
});

test('prompt-grouped batches summarize only latest outcomes while retaining all prior attempts', async () => {
  const { promptsInGeneration, currentBatchSummary } = await import('../public/generations.mjs');
  const jobs=[{id:'old-error',draft:{promptId:'a',title:'A'},createdAt:'2026-01',status:'failed'},
    {id:'old-review',draft:{promptId:'a',title:'A'},createdAt:'2026-02',status:'succeeded',overallReview:'fail'},
    {id:'recovered',draft:{promptId:'a',title:'Renamed A'},createdAt:'2026-03',status:'succeeded',overallReview:'pass'},
    {id:'running',draft:{promptId:'b',title:'B'},createdAt:'2026-04',status:'running'},
    {id:'unreviewed',draft:{promptId:'c',title:'C'},createdAt:'2026-04',status:'succeeded'}];
  const prompts=promptsInGeneration(jobs);
  assert.equal(prompts.length,3);assert.equal(prompts[0].current.id,'recovered');assert.deepEqual(prompts[0].previous.map(j=>j.id),['old-review','old-error']);
  assert.deepEqual(currentBatchSummary(prompts),{passed:1,failed:0,errors:0,running:1,needsReview:1});
  assert.deepEqual(jobs.map(j=>j.id),['old-error','old-review','recovered','running','unreviewed']);
});

test('a recovered or currently running prompt never reruns its historical failed reviews', async () => {
  const { promptsInGeneration, reviewRetryCandidates } = await import('../public/generations.mjs');
  const jobs=[{id:'old',draft:{promptId:'a'},createdAt:'2026-01',status:'succeeded',overallReview:'fail'},
    {id:'recovered',draft:{promptId:'a'},createdAt:'2026-02',status:'succeeded',overallReview:'pass'},
    {id:'old-b',draft:{promptId:'b'},createdAt:'2026-01',status:'succeeded',overallReview:'fail'},
    {id:'running',draft:{promptId:'b'},createdAt:'2026-02',status:'running'}];
  assert.deepEqual(reviewRetryCandidates(promptsInGeneration(jobs).map(p=>p.current),jobs),[]);
});

test('generation rows show each take’s actual outcome even after a successful retry', async () => {
  const { takeGenerationStatus } = await import('../public/generations.mjs');
  assert.deepEqual(takeGenerationStatus({status:'failed',error:'Provider rejected',retryJobId:'successful-retry'}),{label:'Error',tone:'danger'});
  assert.deepEqual(takeGenerationStatus({status:'failed',retryJobId:'successful-retry'}),{label:'Error',tone:'danger'});
  assert.deepEqual(takeGenerationStatus({status:'succeeded',retryOfJobId:'failed'}),{label:'Succeeded',tone:'success'});
  assert.deepEqual(takeGenerationStatus({status:'running'}),{label:'Running',tone:'info'});
  assert.deepEqual(takeGenerationStatus({status:'submission_unknown'}),{label:'Error',tone:'danger'});
});

test('foldable status groups separate passed reviews, running requests, review failures and generation errors', async () => {
  const { promptStatusGroups } = await import('../public/generations.mjs');
  const prompts=[{current:{id:'pass',status:'succeeded',overallReview:'pass'}},{current:{id:'running',status:'running'}},{current:{id:'unreviewed',status:'succeeded'}},{current:{id:'review-fail',status:'succeeded',overallReview:'fail'}},{current:{id:'error',status:'failed'}}];
  const groups=promptStatusGroups(prompts);
  assert.deepEqual(groups.map(g=>[g.label,g.prompts.length]),[['Succeeded',1],['Running',1],['Need review',1],['Failed review',1],['Error',1]]);
  assert.equal(groups.find(g=>g.id==='review').prompts[0].current.id,'unreviewed');
  assert.equal(groups.find(g=>g.id==='review-failed').tone,'review-failed');
  const retries=promptStatusGroups([{current:{status:'running',overallReview:'fail'}},{current:{status:'failed',overallReview:'fail'}}]);
  assert.deepEqual(retries.map(g=>g.id),['running','error','succeeded','review','review-failed']);
  const empty=promptStatusGroups([]);
  assert.deepEqual(empty.map(g=>g.id),['succeeded','running','review','review-failed','error']);
  assert.ok(empty.every(g=>g.prompts.length===0));
});

test('batch list info distinguishes errors, review failures and optional successful-take notes', async () => {
  const { generationInfo } = await import('../public/generations.mjs');
  assert.equal(generationInfo({status:'failed',error:'Provider rejected'}),'Error: Provider rejected');
  assert.equal(generationInfo({status:'succeeded',overallReview:'pass'}),'');
  assert.equal(generationInfo({status:'succeeded',overallReview:'pass',notes:'Keep this one'}),'Keep this one');
  assert.match(generationInfo({status:'succeeded',overallReview:'fail',reviewCriteria:[{id:'vowel',name:'Sings ahh',type:'binary'}],reviews:{vowel:{value:'fail'}}}),/^Review: Sings ahh/);
});
test('batch columns sort titles and take counts without mutating prompt groups', async () => {
  const { sortGenerationPrompts } = await import('../public/generations.mjs');
  const groups=[{id:'b',current:{draft:{title:'Voice 10'},status:'failed'},previous:[]},{id:'a',current:{draft:{title:'Voice 2'},status:'succeeded',overallReview:'pass'},previous:[{}]}];
  assert.deepEqual(sortGenerationPrompts(groups,'title',1).map(p=>p.id),['a','b']);
  assert.deepEqual(sortGenerationPrompts(groups,'title',-1).map(p=>p.id),['b','a']);
  assert.deepEqual(sortGenerationPrompts(groups,'takes',1).map(p=>p.id),['b','a']);
  assert.deepEqual(groups.map(p=>p.id),['b','a']);
});
test('batch error reruns only confirmed terminal errors without an existing retry', async () => {
  const { errorRetryCandidates } = await import('../public/generations.mjs');
  const jobs=[{id:'failed',status:'failed'},{id:'unknown',status:'submission_unknown'},{id:'running',status:'running'},{id:'retried',status:'failed',retryJobId:'retry'},{id:'expired',status:'expired'}];
  assert.deepEqual(errorRetryCandidates(jobs).map(j=>j.id),['failed','expired']);
});

test('batch columns sort failed review and generation counts across all prompt attempts', async () => {
  const { sortGenerationPrompts } = await import('../public/generations.mjs');
  const groups=[{id:'a',current:{draft:{title:'A'},status:'succeeded',overallReview:'pass'},previous:[{status:'failed'},{status:'succeeded',overallReview:'fail'}]},{id:'b',current:{draft:{title:'B'},status:'failed'},previous:[{status:'failed'}]},{id:'c',current:{draft:{title:'C'},status:'succeeded',overallReview:'fail'},previous:[{status:'succeeded',overallReview:'fail'}]}];
  assert.deepEqual(sortGenerationPrompts(groups,'reviewFailures',-1).map(p=>p.id),['c','a','b']);
  assert.deepEqual(sortGenerationPrompts(groups,'genFailures',-1).map(p=>p.id),['b','a','c']);
});

test('status list heights fit short content and share only the remaining constrained space', async () => {
  const { statusListHeights } = await import('../public/generations.mjs');
  assert.deepEqual(statusListHeights([24,24],200),[24,24]);
  assert.deepEqual(statusListHeights([24,400],200),[24,176]);
  assert.deepEqual(statusListHeights([24,400,600],224),[24,100,100]);
  assert.deepEqual(statusListHeights([400,600],200),[100,100]);
  assert.deepEqual(statusListHeights([400],200),[200]);
  assert.deepEqual(statusListHeights([],200),[]);
  assert.deepEqual(statusListHeights([20,40],0),[0,0]);
});

test('prompt generation headers summarize the latest result with reviewed success counts', async () => {
  const { promptGenerationSummary } = await import('../public/generations.mjs');
  const previous=[{status:'failed',error:'Oops'},{status:'succeeded',overallReview:'fail'}];
  assert.deepEqual(promptGenerationSummary({current:{status:'succeeded',overallReview:'pass'},previous}),{label:'Succeeded',tone:'success',count:1,unit:'takes'});
  assert.deepEqual(promptGenerationSummary({current:{status:'succeeded',overallReview:'fail'},previous}),{label:'Failed review',tone:'review-failed',count:2,unit:'failed reviews'});
  assert.deepEqual(promptGenerationSummary({current:{status:'failed'},previous}),{label:'Error',tone:'danger',count:2,unit:'errors'});
  assert.equal(promptGenerationSummary({current:{status:'running'},previous}).label,'Running');
  assert.equal(promptGenerationSummary({current:{status:'succeeded'},previous:[]}).label,'Need review');
});

test('prompt sections prioritize current status and retain chosen sorting within each status', async () => {
  const { sortPromptGenerationSections } = await import('../public/generations.mjs');
  const make=(id,title,status,overallReview)=>({id,current:{draft:{title},status,overallReview},previous:[]});
  const prompts=[make('pass','A','succeeded','pass'),make('review','B','succeeded'),make('failed','C','succeeded','fail'),make('error','D','failed'),make('run-z','Z','running'),make('run-e','E','queued')];
  assert.deepEqual(sortPromptGenerationSections(prompts).map(p=>p.id),['run-e','run-z','error','failed','review','pass']);
  assert.deepEqual(sortPromptGenerationSections(prompts,'title',-1).map(p=>p.id),['run-z','run-e','error','failed','review','pass']);
  assert.equal(prompts[0].id,'pass');
});

test('recent prompt generations combine batches, preserve full history and cap visible rows at twenty', async () => {
  const { recentPromptGenerations,promptTakeSummary } = await import('../public/generations.mjs');
  const jobs=Array.from({length:25},(_,i)=>({id:'j'+i,batchId:i<10?'old':'new',createdAt:new Date(Date.UTC(2026,9,1,0,i)).toISOString(),draft:{promptId:'p',title:i<10?'Old prompt name':'New prompt name'},status:i===0?'failed':'succeeded',overallReview:i===1?'fail':null}));
  const groups=recentPromptGenerations([...jobs,{id:'other',createdAt:jobs[0].createdAt,draft:{promptId:'q',title:'Other'},status:'running'}]);
  assert.equal(groups.length,2);const prompt=groups.find(p=>p.id==='p');
  assert.equal(prompt.recent.length,20);assert.equal(prompt.previous.length,24);
  assert.equal(prompt.recent[0].id,'j24');assert.equal(prompt.recent.at(-1).id,'j5');
  assert.equal(prompt.previous.at(-1).id,'j0');
  assert.deepEqual(promptTakeSummary(jobs[24],jobs),{number:25,reviewFailed:1,errors:1});
  assert.equal(jobs[0].id,'j0');
});
test('generation error display distinguishes failures from successful output and preserves full errors', async () => {
  const { generationErrorMessage } = await import('../public/generations.mjs');
  assert.equal(generationErrorMessage({status:'failed',error:'Provider rejected\nSafety details'}),'Provider rejected\nSafety details');
  assert.match(generationErrorMessage({status:'expired'}),/expired/);
  assert.equal(generationErrorMessage({status:'succeeded',assetId:'video'}),'');
  assert.equal(generationErrorMessage(null),'');
});

test('version outcome counts isolate prompt, template family and version and exclude running or unreviewed takes', async () => {
  const {promptVersionSummary,takeReviewStatus,promptGenerationSummary}=await import('../public/generations.mjs');
  const make=(id,status,overallReview,version=15,promptId='p',templateId='template')=>({id,status,overallReview,draft:{promptId,templateSource:{templateId,version,versionId:templateId+'-'+version}}});
  const current=make('latest','succeeded','pass');
  const jobs=[current,make('pass','succeeded','pass'),make('fail','succeeded','fail'),make('error','failed','fail'),make('pending','succeeded',null),make('running','running','fail'),make('old-pass','succeeded','pass',14),make('old-error','failed',null,14),make('other-prompt','succeeded','pass',15,'other'),make('other-family','succeeded','pass',15,'p','other')];
  assert.deepEqual(promptVersionSummary(current,jobs),{succeeded:2,failed:1,errors:1});
  assert.deepEqual(promptVersionSummary(jobs[6],jobs),{succeeded:1,failed:0,errors:1});
  assert.equal(promptGenerationSummary({current,previous:jobs.slice(1)}).count,2);
  assert.deepEqual(jobs.slice(0,6).map(j=>takeReviewStatus(j).label),['Succeeded','Succeeded','Failed Review','Error','Unreviewed','Running']);
  assert.equal(takeReviewStatus({status:'cancelled'}).label,'Error');
  const legacy={id:'legacy',status:'succeeded',overallReview:'pass',draft:{promptId:'p'}};
  assert.deepEqual(promptVersionSummary(legacy,[...jobs,legacy]),{succeeded:1,failed:0,errors:0});
});

test('take change markers compare recorded inputs with the preceding take independently of template versions', async () => {
  const {takeInputChanges}=await import('../public/generations.mjs');
  const draft={promptId:'p',title:'Singer',templateSource:{version:15},prompt:'Sing {note}',variables:[{name:'note',value:'C4',defaultValue:'B3'}],sections:[{id:'one',title:'Vocal',text:'Ahh'}],assetAliases:[{id:'voice',source:'local',assetId:'voice-a'}],duration:5};
  const first={id:'a',createdAt:'2026-10-20',draft},same={id:'b',createdAt:'2026-10-21',draft:structuredClone(draft),overallReview:'fail'};
  assert.deepEqual(takeInputChanges(first,[first,same]),[]);
  assert.deepEqual(takeInputChanges(same,[first,same]),[]);
  const changed={id:'c',createdAt:'2026-10-22',draft:structuredClone(draft)};
  changed.draft.variables[0].value='D4';
  assert.deepEqual(takeInputChanges(changed,[first,same,changed]),['{note}: "C4" → "D4"']);
  changed.draft.sections[0].text='Sustain ahh';changed.draft.assetAliases[0].assetId='voice-b';changed.draft.duration=4;
  assert.deepEqual(takeInputChanges(changed,[first,same,changed]),['{note}: "C4" → "D4"','Prompt text changed','Reference assets changed','duration: 5 → 4']);
  const other={id:'d',createdAt:'2026-10-23',draft:{...draft,promptId:'other'}};
  assert.deepEqual(takeInputChanges(other,[first,same,changed,other]),[]);
  const next={id:'e',createdAt:'2026-10-24',draft:structuredClone(changed.draft)};
  next.draft.title='Renamed';next.draft.sections[0].id='new-section-id';next.draft.templateSource.version=16;
  assert.deepEqual(takeInputChanges(next,[next,other,changed,same,first]),[]);
  assert.equal(takeInputChanges(null,[]).length,0);
});

test('prompt version rows collapse repeated takes while retaining every take and counting before the visible cap', async () => {
  const {promptVersionGenerations,promptVersionSummary}=await import('../public/generations.mjs');
  const make=(id,version,createdAt,promptId='p')=>({id,createdAt,status:'succeeded',overallReview:'pass',draft:{promptId,title:'Singer',...(version?{templateSource:{templateId:'t',versionId:'v'+version,version}}:{})}});
  const jobs=[make('v15-first',15,'2026-10-19'),make('v14',14,'2026-10-18'),make('v15-second',15,'2026-10-20'),make('unversioned',null,'2026-10-17'),make('other',15,'2026-10-21','q')];
  const p=promptVersionGenerations(jobs).find(p=>p.id==='p');
  assert.deepEqual(p.versions.map(v=>v.current.id),['v15-second','v14','unversioned']);
  assert.deepEqual(p.versions[0].jobs.map(j=>j.id),['v15-second','v15-first']);
  assert.deepEqual(promptVersionSummary(p.versions[0].current,jobs),{succeeded:2,failed:0,errors:0});
  assert.equal(p.versionCount,3);assert.equal(p.previous.length,3);
  const limited=promptVersionGenerations(jobs,1).find(p=>p.id==='p');
  assert.equal(limited.versions.length,1);assert.equal(limited.versionCount,3);
  assert.equal(jobs[0].id,'v15-first');
});

test('prompt sidebar reports running work first and isolates success, failed review and error lights by prompt', async () => {
  const {promptSidebarStatus}=await import('../public/generations.mjs');
  const make=(id,promptId,status,overallReview,createdAt='2026-10-21')=>({id,draft:{promptId,title:promptId},status,overallReview,createdAt});
  const prompt={promptId:'p',title:'Renamed'},passed=make('pass','p','succeeded','pass'),failed=make('failed','q','succeeded','fail'),error=make('error','r','failed');
  assert.deepEqual(promptSidebarStatus([passed,failed,error],prompt),{label:'Succeeded',tone:'success',kind:'light'});
  assert.equal(promptSidebarStatus([passed,failed,error],{promptId:'q',title:'q'}).tone,'review-failed');
  assert.equal(promptSidebarStatus([passed,failed,error],{promptId:'r',title:'r'}).tone,'danger');
  assert.equal(promptSidebarStatus([passed,make('running','p','queued',null,'2026-10-20')],prompt).kind,'spinner');
  assert.equal(promptSidebarStatus([{...passed,assetId:'video',pitchAnalyses:[{assetId:'video',status:'running'}]}],prompt).label,'Checking pitch');
  assert.equal(promptSidebarStatus([make('unreviewed','p','succeeded')],prompt).label,'Unreviewed');
  assert.equal(promptSidebarStatus([passed],{promptId:'empty',title:'Empty'}).kind,'empty');
  assert.equal(promptSidebarStatus([passed,make('new','p','failed',null,'2026-10-22')],prompt).label,'Error');
});

test('failed checklist items determine take status unless explicitly approved, and expose the reason', async () => {
  const {takeReviewStatus,promptGenerationSummary}=await import('../public/generations.mjs');
  const take={id:'take',status:'succeeded',assetId:'video',overallReview:null,reviewCriteria:[{id:'opening',type:'binary',name:'Opening timing'}],reviews:{opening:{value:'fail'}}};
  assert.deepEqual(takeReviewStatus(take),{label:'Failed Review',tone:'review-failed',reason:'Opening timing'});
  assert.equal(promptGenerationSummary({current:take,previous:[]}).label,'Failed review');
  assert.deepEqual(takeReviewStatus({...take,overallReview:'pass'}),{label:'Succeeded',tone:'success'});
  assert.equal(takeReviewStatus({...take,reviews:{}}).label,'Unreviewed');
  const automatic={...take,reviews:{},pitchAnalyses:[{criterionId:'opening',assetId:'video',status:'fail'}]};
  assert.equal(takeReviewStatus(automatic).reason,'Opening timing (automatic)');
  const defaulted={...take,reviews:{},reviewCriteria:[{...take.reviewCriteria[0],defaultValue:'fail'}]};
  assert.equal(takeReviewStatus(defaulted).reason,'Opening timing (default)');
  assert.equal(takeReviewStatus({...take,status:'failed',error:'Provider error'}).label,'Error');
});

test('prompt subversions reconstruct input changes per template version and remain unchanged for reruns', async () => {
  const {promptTakeRevisions}=await import('../public/generations.mjs');
  const make=(id,date,note='C4',version=15,promptId='p')=>({id,createdAt:date,status:'succeeded',draft:{promptId,title:'Singer',prompt:'Sing {note}',variables:[{name:'note',value:note}],templateSource:{templateId:'template',versionId:'version'+version,version},sections:[],assetAliases:[]}});
  const a=make('a','2026-10-01'),b=make('b','2026-10-02'),c=make('c','2026-10-03','D4'),d=make('d','2026-10-04','D4');
  d.draft.assetAliases=[{id:'voice',assetId:'new-voice',source:'local'}];
  const e=make('e','2026-10-05','F4',16),f={...structuredClone(d),id:'f',createdAt:'2026-10-06',overallReview:'fail',favorite:true};
  f.draft.title='Renamed singer';
  const g={...structuredClone(f),id:'g',createdAt:'2026-10-07'};g.draft.duration=4;
  const other=make('other','2026-10-08','F4',15,'other');
  const jobs=[g,d,b,f,a,c,e,other],revisions=promptTakeRevisions(jobs);
  assert.deepEqual(['a','b','c','d','e','f','g','other'].map(id=>revisions.get(id).label),['v15','v15','v15.1','v15.2','v16','v15.2','v15.3','v15']);
  assert.deepEqual(revisions.get('c').changes,['{note}: "C4" → "D4"']);
  assert.deepEqual(revisions.get('f').changes,['Reference assets changed']);
  assert.deepEqual(revisions.get('g').changes,['duration: (not recorded) → 4']);
  const rerun={...structuredClone(g),id:'last',createdAt:'2026-10-09'};
  const appended=promptTakeRevisions([...jobs,rerun]);
  for(const [id,revision] of revisions) assert.deepEqual(appended.get(id),revision);
  assert.equal(appended.get('last').label,'v15.3');
  assert.equal(jobs[0].id,'g');
});

test('automatic random and sequence seeds do not create a new authored prompt subversion per take', async () => {
  const {promptTakeRevisions}=await import('../public/generations.mjs');
  for(const mode of ['random','sequence']) {
    const jobs=[1,2,3].map(i=>({id:'s'+i,createdAt:`2026-11-0${i}`,status:'succeeded',seedSelection:{mode,seed:100+i,startingSeed:101,index:i-1},draft:{promptId:'p',title:'Singer',prompt:'Sing ah',sections:[],assetAliases:[],variables:[],seed:100+i,seedMode:mode,templateSource:{version:1,templateId:'t',versionId:'v'}}}));
    const revisions=promptTakeRevisions(jobs);
    assert.deepEqual(jobs.map(j=>revisions.get(j.id).label),['v1','v1','v1']);
  }
});

test('rerunning a recorded random or sequence seed keeps its original prompt subversion', async () => {
 const {promptTakeRevisions}=await import('../public/generations.mjs');
 const {retrySeed}=await import('../lib/generation-seeds.mjs');
 for(const mode of ['random','sequence']) {
  const original={id:'a',createdAt:'2026-11-01',status:'failed',seedSelection:{mode,seed:12347,startingSeed:12345,index:2},draft:{provider:'modelark',model:'dreamina-seedance-2-5-260628',promptId:'p',title:'Singer',prompt:'Sing ah',sections:[],assetAliases:[],seedMode:mode,seed:12347,templateSource:{version:1,templateId:'t',versionId:'v'}}};
  const planned=retrySeed(original);
  const repeat={...original,id:'b',createdAt:'2026-11-02',draft:planned.draft,seedSelection:planned.selection};
  const revisions=promptTakeRevisions([repeat,original]);
  assert.equal(revisions.get('a').label,revisions.get('b').label);
  assert.equal(repeat.draft.seed,12347);
 }
});


test('latest submission highlights every take together regardless of playback, review or input order', async () => {
  const {latestSubmissionTakeIds}=await import('../public/generations.mjs');
  const old={id:'old',batchId:'before',createdAt:'2026-11-25T22:00:00Z',favorite:true};
  const latest=Array.from({length:6},(_,i)=>({id:'new'+i,batchId:'current',createdAt:'2026-11-25T23:00:00Z',watchedAt:'now',overallReview:i%2?'pass':'fail'}));
  assert.deepEqual([...latestSubmissionTakeIds([old,...latest].reverse())].sort(),latest.map(j=>j.id).sort());
  assert.deepEqual([...latestSubmissionTakeIds([])],[]);
  assert.deepEqual([...latestSubmissionTakeIds([{id:'legacy-a',createdAt:'2026-11-25T22:00:00Z'},{id:'legacy-b',createdAt:'2026-11-25T23:00:00Z'}])],['legacy-b']);
});


test('completed takes show Checking pitch until current-media analysis finishes, ahead of earlier review results', async () => {
  const {takeReviewStatus,pitchCheckPending}=await import('../public/generations.mjs');
  const take={status:'succeeded',assetId:'video',overallReview:'pass',pitchAnalyses:[]};
  for(const status of ['queued','running']){
    const checking={...take,pitchAnalyses:[{assetId:'video',status}]};
    assert.equal(pitchCheckPending(checking),true);
    assert.deepEqual(takeReviewStatus(checking),{label:'Checking pitch',tone:'info'});
    assert.equal(takeReviewStatus({...checking,overallReview:'fail'}).label,'Checking pitch');
  }
  assert.equal(takeReviewStatus({...take,pitchAnalyses:[{assetId:'video',status:'pass'}]}).label,'Succeeded');
  assert.equal(takeReviewStatus({...take,overallReview:'fail',pitchAnalyses:[{assetId:'video',status:'fail'}]}).label,'Failed Review');
  assert.equal(pitchCheckPending({...take,pitchAnalyses:[{assetId:'old-video',status:'running'}]}),false);
  assert.equal(takeReviewStatus({...take,status:'failed',error:'Provider error',pitchAnalyses:[{assetId:'video',status:'running'}]}).label,'Error');
});

test('take numbers count attempts within the exact prompt revision and reset for input changes', async () => {
  const {promptTakeRevisions}=await import('../public/generations.mjs');
  const make=(id,date,text='Sing C4',version=1,promptId='singer')=>({id,createdAt:date,status:'succeeded',draft:{promptId,title:'Singer',prompt:text,sections:[],assetAliases:[],variables:[],templateSource:{version,templateId:'template',versionId:'v'+version}}});
  const a=make('a','2026-11-01'),b={...make('b','2026-11-02'),status:'failed'},c=make('c','2026-11-03','Sing D4'),d=make('d','2026-11-04','Sing D4'),e=make('e','2026-11-05','Sing E4',2),f=make('f','2026-11-06','Sing D4'),other=make('other','2026-11-07','Sing C4',1,'other');
  const jobs=[f,d,b,other,a,e,c], revisions=promptTakeRevisions(jobs);
  assert.deepEqual([a,b,c,d,e,f,other].map(j=>revisions.get(j.id).takeLabel),['v1 · t1','v1 · t2','v1.1 · t1','v1.1 · t2','v2 · t1','v1.1 · t3','v1 · t1']);
  assert.equal(promptTakeRevisions(jobs.map(j=>({...j,overallReview:'pass',favorite:true}))).get('f').take,3);
});

test('simultaneous takes use batch order and retain their identifiers when input order changes', async () => {
  const {promptTakeRevisions}=await import('../public/generations.mjs');
  const jobs=[3,1,2].map(i=>({id:'job'+i,batchId:'batch',batchIndex:i,createdAt:'2026-11-27T12:00:00Z',draft:{promptId:'p',prompt:'Sing',templateSource:{version:1,versionId:'v',templateId:'t'}}}));
  const first=promptTakeRevisions(jobs), second=promptTakeRevisions([...jobs].reverse());
  for(const job of jobs) {assert.equal(first.get(job.id).take,job.batchIndex);assert.deepEqual(first.get(job.id),second.get(job.id));}
});
