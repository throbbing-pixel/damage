import test from 'node:test';
import assert from 'node:assert/strict';
import { pitchLeaderboard, pitchOutcome } from '../public/pitch-leaderboard.mjs';
const prompts=Array.from({length:9},(_,i)=>({id:'s'+i,name:'Singer '+i}));
let sequence=0;
function take(s,status='pass',extra={}) {
 const n=++sequence;
 return {id:'j'+n,createdAt:new Date(n*1000).toISOString(),status:'succeeded',assetId:'a'+n,
 draft:{promptId:s,prompt:'Sing {note}',sections:[],variables:[{name:'note',value:'C4'}],templateSource:{templateId:'t',versionId:'v',version:15,name:'Singing'},provider:'modelark',model:'seedance',duration:4,resolution:'480p'},pitchAnalyses:[{id:'r'+n,status,assetId:'a'+n,createdAt:new Date(n*1000).toISOString()}],...extra};
}
test('singers have equal weight and excessive retries cannot lower the group score',()=>{
 const jobs=prompts.slice(0,8).map(p=>take(p.id));
 jobs.push(take('s8','fail'),take('s8','fail'),take('s8','fail'));
 const before=pitchLeaderboard({prompts,jobs})[0];
 assert.equal(before.score,800/9);assert.equal(before.provisional,false);assert.equal(before.firstTry,8);
 for(let i=0;i<30;i++)jobs.push(take('s8','fail'));
 const after=pitchLeaderboard({prompts,jobs})[0];
 assert.equal(after.score,before.score);assert.equal(after.jobs.length,41);
 jobs.push(take('s8','pass'));assert.equal(pitchLeaderboard({prompts,jobs})[0].eventual,9);
 assert.equal(pitchLeaderboard({prompts,jobs})[0].score,before.score);
});
test('first three weights, pending results, provider errors and final renders',()=>{
 const jobs=[take('s0','fail'),take('s0','pass'),take('s1','fail'),take('s1','fail'),take('s1','pass'),take('s2','pass',{assetId:null,status:'failed'}),take('s2','pass'),take('s3','fail',{sourceDraftJobId:'original'}),take('s3','pass'),take('s4','inconclusive')];
 const g=pitchLeaderboard({prompts:prompts.slice(0,5),jobs})[0];
 assert.deepEqual(['s0','s1','s2','s3','s4'].map(id=>g.singers.find(s=>s.id===id).score),[75,50,100,100,null]);assert.equal(g.errors,1);assert.equal(g.scored,4);assert.equal(g.provisional,true);
});
test('changing singer variables and media keeps a cohort; text/settings changes split it',()=>{
 const a=take('s0'),b=take('s1');b.draft.variables[0].value='D4';b.draft.assetAliases=[{id:'voice',assetId:'other'}];
 const c=take('s0');c.draft.prompt='New text';const d=take('s0');d.draft.duration=5;
 const groups=pitchLeaderboard({prompts,jobs:[a,b,c,d]});assert.equal(groups.length,3);assert.equal(groups.find(g=>g.jobs.length===2).variant,1);
});
test('archived prompts excluded; incomplete comparisons rank after complete ones',()=>{
 const a=take('s0'),b=take('s1','fail'),c=take('s1','fail'),d=take('s1','fail');
 const v=take('s0');v.draft.templateSource.version=16;
 const archived=take('old');archived.draft.templateSource.version=17;
 const groups=pitchLeaderboard({prompts:[...prompts.slice(0,2),{id:'old',name:'Old',archivedAt:'today'}],jobs:[a,b,c,d,v,archived]});
 assert.equal(groups.length,2);assert.equal(groups[0].version,15);assert.equal(groups[0].score,50);assert.equal(groups[1].score,100);assert.equal(groups[1].provisional,true);
});
test('latest pitch evidence for the exact asset wins independently of overall approval',()=>{
 const j=take('s0','fail',{overallReview:'pass'});j.pitchAnalyses.push({status:'pass',assetId:'wrong',createdAt:'2099'});
 assert.equal(pitchOutcome(j),'fail');j.pitchAnalyses.push({status:'pass',assetId:j.assetId,createdAt:'2098'});assert.equal(pitchOutcome(j),'pass');
});

test('an unchecked early attempt cannot be skipped to claim a first-take pass',()=>{
 const a=take('s0','inconclusive'),b=take('s0','pass');
 const group=pitchLeaderboard({prompts:[prompts[0]],jobs:[a,b]})[0];
 assert.equal(group.score,null);assert.equal(group.scored,0);assert.equal(group.eventual,1);assert.equal(group.provisional,true);
});

test('same-timestamp batch takes preserve creation order from newest-first storage',()=>{
 const first=take('s0','pass'),second=take('s0','fail');first.id='z-first';second.id='a-second';second.createdAt=first.createdAt;
 const group=pitchLeaderboard({prompts:[prompts[0]],jobs:[second,first]})[0];assert.equal(group.score,100);
});

test('prompt summary ranks eventual successes by attempts, then unsuccessful prompts by failures',()=>{
 const jobs=[take('s0','fail'),take('s0','fail'),take('s0','fail'),take('s0','pass'),take('s1','pass'),take('s2','fail'),take('s2','pass'),take('s3','fail'),take('s3','fail'),take('s4','fail')];
 const g=pitchLeaderboard({prompts:prompts.slice(0,5),jobs})[0];
 assert.deepEqual(g.singers.map(s=>s.id),['s1','s2','s0','s4','s3']);
 const fourth=g.singers.find(s=>s.id==='s0');assert.equal(fourth.successAttempt,4);assert.equal(fourth.failuresBeforeSuccess,3);assert.equal(fourth.score,0);
});
test('summary preserves every recorded variable set and points to first successful take',()=>{
 const fail=take('s0','fail'),pass=take('s0','pass'),later=take('s0','fail');
 pass.draft.variables[0].value='D4';later.draft.variables[0].value='E4';
 const s=pitchLeaderboard({prompts:[prompts[0]],jobs:[fail,pass,later]})[0].singers[0];
 assert.equal(s.primaryTakeId,pass.id);assert.equal(s.variableSets.length,3);
 assert.deepEqual(s.variableSets.map(v=>v.variables[0].value),['C4','D4','E4']);assert.equal(s.failuresBeforeSuccess,1);assert.equal(s.failures,2);assert.equal(s.passes,1);
});

test('selected checklist items distinguish note class from octave and preserve reviews', async()=>{
 const {checklistOutcome}=await import('../public/pitch-leaderboard.mjs');
 const j=take('s0','fail');
 j.reviewCriteria=[{id:'note',type:'binary',name:'Note',pitchMetric:'note'},{id:'octave',type:'binary',name:'Octave',octaveOf:'note'}];
 Object.assign(j.pitchAnalyses[0],{criterionId:'note',settings:{targetNote:'C4'},noteMatchPercent:100,octaveMatchPercent:0});
 const before=JSON.stringify(j);
 assert.equal(checklistOutcome(j,[{id:'note'}]),'pass');
 assert.equal(checklistOutcome(j,[{id:'note'},{id:'octave'}]),'fail');
 assert.equal(checklistOutcome(j,[]),'pending');
 assert.equal(JSON.stringify(j),before);
 assert.equal(pitchLeaderboard({prompts:[prompts[0]],jobs:[j]},[{id:'note'}])[0].score,100);
 assert.equal(pitchLeaderboard({prompts:[prompts[0]],jobs:[j]},[{id:'octave'}])[0].score,0);
});
test('checklist selection respects manual results, missing items, defaults and rating thresholds',async()=>{
 const {checklistOutcome,leaderboardCriteria}=await import('../public/pitch-leaderboard.mjs');
 const j=take('s0');j.reviewCriteria=[{id:'timing',name:'Timing',type:'binary'},{id:'quality',name:'Quality',type:'score'},{id:'happy',name:'Happy',type:'binary',defaultValue:'pass'}];
 j.reviews={timing:{value:'pass'},quality:{value:3}};
 assert.equal(checklistOutcome(j,[{id:'timing'}]),'pass');
 assert.equal(checklistOutcome(j,[{id:'missing'}]),'pending');
 assert.equal(checklistOutcome(j,[{id:'quality',minScore:4}]),'fail');
 assert.equal(checklistOutcome(j,[{id:'quality',minScore:3},{id:'happy'}]),'pass');
 j.reviews.timing.value=null;assert.equal(checklistOutcome(j,[{id:'timing'}]),'pending');
 j.reviews.timing.value='fail';assert.equal(checklistOutcome(j,[{id:'timing'},{id:'missing'}]),'fail');
 const criteria=leaderboardCriteria({reviewCriteria:[{id:'timing',name:'New timing'}],jobs:[j]});
 assert.equal(criteria.find(c=>c.id==='timing').name,'New timing');assert.equal(criteria.length,3);
});
test('selected automatic criterion uses newest matching evidence and manual overrides',async()=>{
 const {checklistOutcome}=await import('../public/pitch-leaderboard.mjs');
 const j=take('s0','fail');j.reviewCriteria=[{id:'pitch',name:'Pitch',type:'binary'}];j.pitchAnalyses[0].criterionId='pitch';
 j.pitchAnalyses.push({criterionId:'pitch',assetId:j.assetId,status:'pass',createdAt:'2098'});
 j.pitchAnalyses.push({criterionId:'pitch',assetId:'other',status:'fail',createdAt:'2099'});
 assert.equal(checklistOutcome(j,[{id:'pitch'}]),'pass');j.reviews={pitch:{value:'fail'}};
 assert.equal(checklistOutcome(j,[{id:'pitch'}]),'fail');
});

test('leaderboard scope compares all active prompts or only the selected prompt without changing history',async()=>{
 const {leaderboardScope}=await import('../public/pitch-leaderboard.mjs');
 const project={prompts:[...prompts.slice(0,2),{id:'archived',name:'Archived',archivedAt:'now'},{id:'deleted',name:'Deleted',deletedAt:'now'}],jobs:[take('s0','pass'),take('s1','fail'),take('archived','pass'),take('deleted','pass')]};
 const before=structuredClone(project),all=leaderboardScope(project),current=leaderboardScope(project,{allActive:false,promptId:'s0'});
 assert.equal(all.prompts.length,2);assert.equal(all.jobs.length,2);assert.equal(pitchLeaderboard(all)[0].total,2);
 assert.equal(current.prompts.length,1);assert.equal(current.jobs.length,1);assert.equal(pitchLeaderboard(current)[0].score,100);
 assert.equal(leaderboardScope(project,{allActive:false,promptId:'archived'}).jobs.length,0);
 assert.equal(leaderboardScope(project,{allActive:false}).jobs.length,0);assert.deepEqual(project,before);
});

test('ranking separates complete results and shows tested coverage even for provisional perfect scores', async()=>{
  const {rankingRows}=await import('../public/pitch-leaderboard-ui.mjs');
  const v=take('s0');v.draft.templateSource.version=16;
  const g=pitchLeaderboard({prompts:prompts.slice(0,2),jobs:[take('s0'),take('s1','fail'),take('s1','fail'),take('s1','fail'),v]});
  const html=rankingRows(g);
  assert.match(html,/Complete[\s\S]*value="50" max="100"[\s\S]*2\/2[\s\S]*Provisional[\s\S]*value="100" max="100"[\s\S]*1\/2/);
});
test('variant graphs distinguish scored prompts, tested prompts and pending scores',async()=>{
  const {variantSummary,rankingRows,promptResults}=await import('../public/pitch-leaderboard-ui.mjs');
  const [g]=pitchLeaderboard({prompts:prompts.slice(0,3),jobs:[take('s0','fail'),take('s0'),take('s1','inconclusive')]});
  const summary=variantSummary(g);
  assert.match(summary,/1 of 3 prompts scored/);
  assert.match(summary,/first take.*value="0" max="1"/);
  assert.match(summary,/within 3 takes.*value="1" max="1"/);
  assert.match(summary,/Eventually passed.*value="1" max="2"/);
  const [pending]=pitchLeaderboard({prompts,jobs:[take('s0')]},[]);
  assert.match(rankingRows([pending]),/Pending/);
  assert.doesNotMatch(variantSummary(pending),/max="0"|NaN/);
  pending.singers[0].name='<sample>';
  const rows=promptResults(pending);
  assert.match(rows,/&lt;sample&gt;/);
  assert.match(rows,/data-leaderboard-take=/);
});
