import test from 'node:test';
import assert from 'node:assert/strict';
import {promptNeedsInspection,takeInspectionState} from '../public/generations.mjs';
const prompt={promptId:'p',title:'Singer'};
const job={id:'j',batchId:'latest',createdAt:'2026-11-27T12:00:00Z',draft:{promptId:'p',title:'Old name'},status:'succeeded',assetId:'a'};
test('uninspected completed takes and errors flag their prompt independently of review results',()=>{
 assert.equal(promptNeedsInspection([{...job,overallReview:'pass'}],prompt),true);
 assert.equal(promptNeedsInspection([{...job,assetId:null,status:'failed',error:'Rejected'}],prompt),true);
 assert.equal(promptNeedsInspection([{...job,assetId:null,status:'running'}],prompt),false);
 assert.equal(promptNeedsInspection([job],{promptId:'other'}),false);
});
test('inspecting one take does not hide other unseen takes; watched legacy takes count as inspected',()=>{
 const inspected={...job,inspectedState:takeInspectionState(job)};
 assert.equal(promptNeedsInspection([inspected],prompt),false);
 assert.equal(promptNeedsInspection([inspected,{...job,id:'second'}],prompt),true);
 assert.equal(promptNeedsInspection([{...job,watchedAt:'today'}],prompt),false);
});
test('a new terminal outcome becomes unseen after inspecting an earlier running state',()=>{
 const running={...job,status:'running',assetId:null};
 const failed={...running,status:'failed',error:'Error',inspectedState:takeInspectionState(running)};
 assert.equal(promptNeedsInspection([failed],prompt),true);
});

test('older unseen submissions do not keep the prompt dot on after the latest takes are inspected',()=>{
 const old={...job,id:'old',batchId:'old-batch',createdAt:'2026-11-26T12:00:00Z'};
 const error={...old,id:'old-error',assetId:null,status:'failed',error:'Old error'};
 const latest={...job,inspectedState:takeInspectionState(job),inspectedAt:'2026-11-27T12:01:00Z'};
 const persisted=JSON.parse(JSON.stringify([old,error,latest]));
 assert.equal(promptNeedsInspection(persisted,prompt),false);
 const next={...job,id:'new',batchId:'next-batch',createdAt:'2026-11-27T13:00:00Z'};
 assert.equal(promptNeedsInspection([...persisted,next],prompt),true);
 assert.equal(promptNeedsInspection([...persisted,{...next,inspectedState:takeInspectionState(next)}],prompt),false);
});
test('the newest legacy single request clears independently of unseen older requests',()=>{
 const old={...job,id:'old',batchId:undefined,createdAt:'2026-11-26T12:00:00Z'};
 const latest={...job,batchId:undefined,inspectedState:takeInspectionState(job)};
 assert.equal(promptNeedsInspection([old,latest],prompt),false);
});
