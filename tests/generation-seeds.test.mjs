import test from 'node:test';
import assert from 'node:assert/strict';
import { generationSeeds, retrySeed, supportsSeed } from '../lib/generation-seeds.mjs';
import { defaultDraft } from '../lib/domain.mjs';
import { seedSequence, recordedSeed } from '../public/generation-seed.mjs';

test('sequences increment per take, are stable across prompts, and reject overflow', () => {
  const d = { ...defaultDraft(), seedMode:'sequence', seed:12345 };
  assert.deepEqual(generationSeeds(d,3).map(s=>s.seed),[12345,12346,12347]);
  assert.deepEqual(generationSeeds(d,3),generationSeeds({...d,title:'Another prompt'},3));
  assert.throws(()=>generationSeeds({...d,seed:4294967295},2),/exceeds/);
  assert.equal(seedSequence('sequence','4294967295',2).valid,false);
  assert.equal(seedSequence('sequence','-1',1).valid,false);
  assert.equal(seedSequence('fixed','4294967295',8).valid,true);
});
test('random mode allocates concrete distinct seeds while fixed mode retains legacy behavior', () => {
  const draws=[42,42,43,44];
  const seeds=generationSeeds({...defaultDraft(),seedMode:'random'},3,()=>draws.shift());
  assert.deepEqual(seeds.map(s=>s.seed),[42,43,44]);
  assert.ok(seeds.every(s=>s.selection.mode==='random'&&s.selection.seed===s.seed));
  assert.deepEqual(generationSeeds({...defaultDraft(),seed:42},3).map(s=>s.seed),[42,42,42]);
});
test('retries reuse recorded seeds, new-seed reruns vary them, and historical unknowns are explicit', () => {
  const source={id:'source',draft:{...defaultDraft(),seed:42}};
  const repeat=retrySeed(source);
  assert.equal(repeat.draft.seed,42); assert.equal(repeat.selection.mode,'repeat');
  const varied=retrySeed(source,true);
  assert.notEqual(varied.draft.seed,42); assert.ok(varied.draft.seed>=0); assert.equal(source.draft.seed,42);
  const legacy=retrySeed({...source,draft:{...source.draft,seed:-1}});
  assert.equal(legacy.selection.originalSeedUnknown,true); assert.ok(legacy.draft.seed>=0);
  assert.match(recordedSeed({...source,seedSelection:repeat.selection}),/42.*reused/);
  assert.match(recordedSeed({draft:{seed:-1}}),/not recorded/);
});
test('unsupported providers retain their provider-controlled random behavior', () => {
  for(const d of [{...defaultDraft(),provider:'higgsfield',model:'bytedance/seedance-2.5'},{...defaultDraft(),provider:'runway',model:'kling_4'}]) {
    assert.equal(supportsSeed(d),false);
    assert.deepEqual(generationSeeds(d,2).map(s=>s.selection),[{mode:'provider-random',seed:null},{mode:'provider-random',seed:null}]);
    assert.throws(()=>retrySeed({id:'source',draft:d},true),/does not expose/);
  }
});

test('legacy final renders never invent a seed that their draft-task payload cannot use', () => {
 const source={id:'final',sourceDraftJobId:'draft',draft:{...defaultDraft(),seed:-1}};
 const planned=retrySeed(source);
 assert.equal(planned.draft.seed,-1);assert.equal(planned.selection.seed,null);
 assert.equal(planned.selection.originalSeedUnknown,true);
 assert.throws(()=>retrySeed(source,true),/original draft/);
});

test('service randomness skips local allocation, omits Runway seed, and survives retries', async () => {
  const { seededPayload } = await import('../lib/generation-seeds.mjs');
  const draft={...defaultDraft(),provider:'runway',model:'seedance2_5',seedMode:'provider-random',seed:-1};
  const seeds=generationSeeds(draft,3,()=>{throw Error('Must not allocate a local seed');});
  assert.deepEqual(seeds.map(s=>s.seed),[-1,-1,-1]);
  assert.ok(seeds.every(s=>s.selection.mode==='provider-random'&&s.selection.seed===null));
  assert.deepEqual(seededPayload({promptText:'Test',seed:123},draft),{promptText:'Test'});
  assert.equal(seededPayload({prompt:'Test'},{...defaultDraft(),seed:-1}).seed,-1);
  const source={id:'service-take',draft,seedSelection:seeds[0].selection};
  assert.equal(retrySeed(source).draft.seed,-1);
  assert.equal(retrySeed(source).selection.mode,'provider-random');
  assert.ok(retrySeed(source,true).draft.seed>=0);
  assert.equal(seedSequence('provider-random','invalid',3).valid,true);
  assert.match(recordedSeed(source),/Service-chosen/);
});
