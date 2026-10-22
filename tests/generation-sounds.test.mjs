import test from 'node:test';
import assert from 'node:assert/strict';
import { createCompletionTracker, createGenerationSounds } from '../public/generation-sounds.mjs';
const job = (id, status, extra={}) => ({id,status,...extra});
test('completion sounds track all project jobs, avoid old results on load, and sound once per outcome', () => {
  const tracker = createCompletionTracker();
  tracker.baseline('p',[job('old','succeeded'),job('one','running'),job('two','queued')]);
  assert.deepEqual(tracker.observe('p',[job('old','succeeded'),job('one','succeeded',{assetId:'video'}),job('two','failed')]),['success','error']);
  assert.deepEqual(tracker.observe('p',[job('old','succeeded'),job('one','succeeded',{assetId:'video',watchedAt:'now'}),job('two','failed',{favorite:true})]),[]);
  assert.deepEqual(tracker.observe('other',[job('old-project','failed')]),[]);
  tracker.baseline('p',[job('two','failed')]);
  assert.deepEqual(tracker.observe('p',[job('two','failed'),job('new','succeeded')]),['success']);
});
test('failures, expired requests and uncertain submissions beep; download recovery rings once', () => {
  const tracker = createCompletionTracker(); tracker.baseline('p',[]);
  for (const status of ['failed','cancelled','expired','submission_unknown','download_pending']) {
    assert.deepEqual(tracker.observe('p',[job('one',status)]),status==='failed'?['error']:[]);
  }
  assert.deepEqual(tracker.observe('p',[job('one','succeeded',{assetId:'ready'})]),['success']);
});
function audioFixture(stored='') {
  const map = new Map([['damage-generation-sounds',stored]]), oscillators=[], instances=[];
  const storage={getItem:k=>map.get(k),setItem:(k,v)=>map.set(k,v)};
  class AudioContext {
    constructor(){this.state='suspended';this.currentTime=12;this.destination={};instances.push(this);}
    async resume(){this.state='running';}
    createOscillator(){const o={frequency:{setValueAtTime:(f,t)=>{o.frequencyValue=f;o.at=t;}},connect(){},disconnect(){},start(){},stop(t){o.stopAt=t;}};oscillators.push(o);return o;}
    createGain(){return {gain:{setValueAtTime(){},linearRampToValueAtTime(){},exponentialRampToValueAtTime(){}},connect(){},disconnect(){}};}
  }
  return {storage,AudioContext,oscillators,instances};
}
test('sound is enabled by default, unlocks on interaction and plays distinct bell and descending beep', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const f=audioFixture(), sounds=createGenerationSounds(f);
  assert.equal(sounds.enabled,true); assert.equal(f.instances.length,0);
  assert.equal(await sounds.arm(),true); assert.equal(f.instances.length,1);
  sounds.baseline('p',[job('one','running')]); sounds.observe('p',[job('one','succeeded')]);
  t.mock.timers.tick(200); await Promise.resolve();
  assert.deepEqual(f.oscillators.map(o=>o.frequencyValue),[880,880*2.76,1174.66,1174.66*2.76]);
  assert.ok(f.oscillators.every(o=>o.stopAt>o.at));
  sounds.observe('p',[job('one','succeeded'),job('two','failed')]);
  t.mock.timers.tick(200); await Promise.resolve();
  assert.deepEqual(f.oscillators.slice(-3).map(o=>o.frequencyValue),[180,180,120]);
  assert.ok(f.oscillators.at(-1).at>f.oscillators.at(-2).at);
});
test('muting is remembered, cancels queued audio, and does not replay finished jobs when reenabled', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const f=audioFixture('off'), sounds=createGenerationSounds(f);
  assert.equal(sounds.enabled,false); assert.equal(await sounds.arm(),false);
  sounds.baseline('p',[]); sounds.observe('p',[job('one','succeeded')]);
  t.mock.timers.tick(200); await Promise.resolve(); assert.equal(f.oscillators.length,0);
  sounds.setEnabled(true); assert.equal(f.storage.getItem('damage-generation-sounds'),'on');
  sounds.observe('p',[job('one','succeeded')]); t.mock.timers.tick(200); await Promise.resolve(); assert.equal(f.oscillators.length,0);
  sounds.observe('p',[job('one','succeeded'),job('two','failed')]); sounds.setEnabled(false);
  t.mock.timers.tick(200); await Promise.resolve(); assert.equal(f.oscillators.length,0);
  assert.equal(createGenerationSounds(f).enabled,false);
});
test('nearby completions coalesce and failures take priority; unavailable browser audio is harmless', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const f=audioFixture(), sounds=createGenerationSounds(f); await sounds.arm(); sounds.baseline('p',[]);
  sounds.observe('p',[job('one','succeeded')]); sounds.observe('p',[job('one','succeeded'),job('two','failed')]);
  t.mock.timers.tick(200); await Promise.resolve(); assert.deepEqual(f.oscillators.map(o=>o.frequencyValue),[180,180,120]);
  assert.equal(await createGenerationSounds({storage:f.storage,AudioContext:null}).arm(),false);
});

test('automatic checks defer the bell through scheduling and running, then report the final result', async () => {
  const {generationOutcome}=await import('../public/generation-sounds.mjs');
  const criterion={id:'pitch',type:'binary',name:'Pitch',evaluator:{automatic:true}};
  const project={reviewCriteria:[criterion],pitchAutomaticSince:{pitch:'2026-10-20'}};
  const take={id:'one',createdAt:'2026-10-21',status:'succeeded',assetId:'video',reviewCriteria:[criterion]};
  const run=status=>({criterionId:'pitch',assetId:'video',automatic:true,status});
  const tracker=createCompletionTracker();tracker.baseline('p',[{...take,status:'running',assetId:undefined}],project);
  assert.equal(generationOutcome(take,project),null);
  assert.deepEqual(tracker.observe('p',[take],project),[]);
  for(const status of ['queued','running']) assert.deepEqual(tracker.observe('p',[{...take,pitchAnalyses:[run(status)]}],project),[]);
  assert.deepEqual(tracker.observe('p',[{...take,pitchAnalyses:[run('pass')]}],project),['success']);
  assert.deepEqual(tracker.observe('p',[{...take,pitchAnalyses:[run('pass')]}],project),[]);
  // Rechecking a completed take does not ring its bell a second time.
  assert.deepEqual(tracker.observe('p',[{...take,pitchAnalyses:[run('running')]}],project),[]);
  assert.deepEqual(tracker.observe('p',[{...take,pitchAnalyses:[run('pass')]}],project),[]);
  for(const status of ['fail','inconclusive']) assert.equal(generationOutcome({...take,pitchAnalyses:[run(status)]},project),'failure');
  assert.equal(generationOutcome({...take,pitchSetupErrors:{pitch:'Missing target note'}},project),'error');
  assert.equal(generationOutcome({...take,pitchAnalyses:[run('error')]},project),'error');
  assert.equal(generationOutcome({...take,pitchAnalyses:[{...run('pass'),assetId:'old-video'}]},project),null);
  assert.equal(generationOutcome({...take,createdAt:'2026-10-19'},project),'success');
  assert.equal(generationOutcome({...take,status:'failed',assetId:undefined},project),'error');
});
test('all automatic checks finish before the final sound and failed analysis never produces a success bell', async () => {
  const {generationOutcome}=await import('../public/generation-sounds.mjs');
  const criteria=['pitch','second'].map(id=>({id,type:'binary',name:id,evaluator:{automatic:true}}));
  const take={id:'one',status:'succeeded',assetId:'video',reviewCriteria:criteria};
  const run=(criterionId,status)=>({criterionId,status,assetId:'video',automatic:true});
  assert.equal(generationOutcome({...take,pitchAnalyses:[run('pitch','pass'),run('second','running')]}),null);
  assert.equal(generationOutcome({...take,pitchAnalyses:[run('pitch','fail'),run('second','running')]}),null);
  assert.equal(generationOutcome({...take,pitchAnalyses:[run('pitch','pass'),run('second','pass')]}),'success');
  const tracker=createCompletionTracker();tracker.baseline('p',[{...take,status:'queued',assetId:undefined}]);
  assert.deepEqual(tracker.observe('p',[take]),[]);
  assert.deepEqual(tracker.observe('p',[{...take,pitchAnalyses:[run('pitch','fail'),run('second','pass')]}]),['failure']);
});

test('audio stays silent during automatic analysis and plays only its final bell or failure beep', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const f=audioFixture(),sounds=createGenerationSounds(f);await sounds.arm();
  const criterion={id:'pitch',type:'binary',name:'Pitch',evaluator:{automatic:true}},project={reviewCriteria:[criterion],pitchAutomaticSince:{pitch:'2026-10-20'}};
  const take={id:'one',status:'succeeded',createdAt:'2026-10-21',assetId:'video',reviewCriteria:[criterion]};
  const checked=(id,status)=>({...take,id,pitchAnalyses:[{criterionId:'pitch',assetId:'video',automatic:true,status}]});
  sounds.baseline('p',[],project);
  sounds.observe('p',[take],project);t.mock.timers.tick(1000);await Promise.resolve();
  assert.equal(f.oscillators.length,0);
  sounds.observe('p',[checked('one','running')],project);t.mock.timers.tick(1000);await Promise.resolve();
  assert.equal(f.oscillators.length,0);
  sounds.observe('p',[checked('one','pass')],project);t.mock.timers.tick(200);await Promise.resolve();
  assert.deepEqual(f.oscillators.map(o=>o.frequencyValue),[880,880*2.76,1174.66,1174.66*2.76]);
  sounds.observe('p',[checked('one','pass'),{...take,id:'two'}],project);t.mock.timers.tick(1000);await Promise.resolve();
  assert.equal(f.oscillators.length,4);
  sounds.observe('p',[checked('one','pass'),checked('two','fail')],project);t.mock.timers.tick(200);await Promise.resolve();
  assert.deepEqual(f.oscillators.slice(4).map(o=>o.frequencyValue),[330,220]);
});

test('generation errors, failed reviews and passed automatic checks have three distinct sounds', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const f=audioFixture(),sounds=createGenerationSounds(f);await sounds.arm();sounds.baseline('p',[]);
  const passed={id:'pass',status:'succeeded',assetId:'a',overallReview:null};
  sounds.observe('p',[passed]);t.mock.timers.tick(200);await Promise.resolve();
  assert.deepEqual(f.oscillators.map(o=>o.frequencyValue),[880,880*2.76,1174.66,1174.66*2.76]);
  const failed={id:'fail',status:'succeeded',assetId:'b',overallReview:'fail'};
  sounds.observe('p',[passed,failed]);t.mock.timers.tick(200);await Promise.resolve();
  assert.deepEqual(f.oscillators.slice(4).map(o=>o.frequencyValue),[330,220]);
  sounds.observe('p',[passed,failed,{id:'error',status:'failed'}]);t.mock.timers.tick(200);await Promise.resolve();
  assert.deepEqual(f.oscillators.slice(6).map(o=>o.frequencyValue),[180,180,120]);
});
