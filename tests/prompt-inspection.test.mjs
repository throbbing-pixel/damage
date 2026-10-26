import test from 'node:test';
import assert from 'node:assert/strict';
import {promptNeedsInspection,takeInspectionState} from '../public/generations.mjs';
const prompt={promptId:'p',title:'Singer'};
const job={id:'j',draft:{promptId:'p',title:'Old name'},status:'succeeded',assetId:'a'};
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
