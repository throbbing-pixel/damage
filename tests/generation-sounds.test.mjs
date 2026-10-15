import test from 'node:test';
import assert from 'node:assert/strict';
import { createCompletionTracker, createGenerationSounds } from '../public/generation-sounds.mjs';
const job = (id, status, extra={}) => ({id,status,...extra});
test('completion sounds track all project jobs, avoid old results on load, and sound once per outcome', () => {
  const tracker = createCompletionTracker();
  tracker.baseline('p',[job('old','succeeded'),job('one','running'),job('two','queued')]);
  assert.deepEqual(tracker.observe('p',[job('old','succeeded'),job('one','succeeded',{assetId:'video'}),job('two','failed')]),['success','failure']);
  assert.deepEqual(tracker.observe('p',[job('old','succeeded'),job('one','succeeded',{assetId:'video',watchedAt:'now'}),job('two','failed',{favorite:true})]),[]);
  assert.deepEqual(tracker.observe('other',[job('old-project','failed')]),[]);
  tracker.baseline('p',[job('two','failed')]);
  assert.deepEqual(tracker.observe('p',[job('two','failed'),job('new','succeeded')]),['success']);
});
test('failures, expired requests and uncertain submissions beep; download recovery rings once', () => {
  const tracker = createCompletionTracker(); tracker.baseline('p',[]);
  for (const status of ['failed','cancelled','expired','submission_unknown','download_pending']) {
    assert.deepEqual(tracker.observe('p',[job('one',status)]),status==='failed'?['failure']:[]);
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
  assert.deepEqual(f.oscillators.slice(-2).map(o=>o.frequencyValue),[330,220]);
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
  t.mock.timers.tick(200); await Promise.resolve(); assert.deepEqual(f.oscillators.map(o=>o.frequencyValue),[330,220]);
  assert.equal(await createGenerationSounds({storage:f.storage,AudioContext:null}).arm(),false);
});
