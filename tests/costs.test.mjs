import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../server.mjs';
import { defaultDraft } from '../lib/domain.mjs';
import { observeUsage, pricePlan, syncUsage, updateCosts } from '../lib/costs.mjs';
import { allAttempts, attemptCost, budgetState, previewCosts, quote, totals } from '../public/costs.mjs';
import { ledgerCsv } from '../public/cost-ui.mjs';
import { rankingRows } from '../public/pitch-leaderboard-ui.mjs';

const draft = {...defaultDraft(),prompt:'A paper bird flies.',provider:'runway',model:'seedance2_5',resolution:'480p',duration:4};
const project = () => ({id:'demo',jobs:[],assets:[]});
const entry = {draft,count:1};
test('list quotes charge output, cap unknown video duration, round Kling and exclude audio references',()=>{
  const p = project();
  p.assets.push({id:'a',mime:'audio/wav'},{id:'v',mime:'video/mp4'});
  assert.equal(quote({...draft,references:['a']},p).estimate,800000);
  assert.equal(quote({...draft,references:['v']},p).estimate,3800000);
  assert.equal(quote({...draft,resolution:'1080p'}).credits,272);
  assert.equal(quote({...draft,model:'kling_4',resolution:'720p',duration:3}).credits,48);
  assert.equal(quote({...draft,model:'gen4.5',duration:5}).credits,60);
  assert.equal(quote({...draft,model:'gen4_turbo',duration:5}).credits,25);
  assert.equal(quote(defaultDraft(),p).estimate,null);
  assert.equal(previewCosts(p,[{draft,count:3},{draft:{...draft,resolution:'720p'},count:2}],2).maximum,14400000);
});

test('attempts survive archive, restoration and edits without double counting or repricing historic charges',()=>{
  const p=project();
  const first={id:'a',draft,status:'failed'}, second={id:'b',draft,assetId:'x',status:'succeeded',overallReview:'pass',cost:{estimate:800000,runwayUSD:900000,elapsedMs:20000}};
  p.jobs=[second]; p.jobArchives=[{jobs:[first]}];
  const t=totals(allAttempts(p),p);
  assert.equal(t.repriced,1);assert.equal(t.perApproved,1700000);assert.equal(t.averageMs,20000);
  assert.equal(t.errorCost,800000);assert.equal(t.confirmed,900000);
  updateCosts(p,{action:'manual',id:'a',value:0});
  p.jobs.push(first);p.jobArchives[0].restoredAt='now';
  assert.equal(totals(allAttempts(p),p).perDelivered,900000);
  updateCosts(p,{action:'manual',id:'b',value:500000});
  assert.equal(totals(p.jobs,p).confirmed,0);
  updateCosts(p,{action:'manual',id:'b',value:null});
  assert.equal(attemptCost(second).value,900000);
  p.jobs.push({id:'c',draft:defaultDraft(),status:'failed'});
  assert.equal(totals(p.jobs,p).perApproved,null);
  assert.throws(()=>updateCosts(p,{action:'manual',id:'a',value:-1}));
});

test('budget keeps its start through edits, reserves retries, releases replaced reservations and counts archived costs',()=>{
  const p=project();
  p.jobs=[{id:'old',draft}];
  updateCosts(p,{action:'limit',limit:2400000});
  const [cost]=pricePlan(p,[entry],2);
  p.jobs.unshift({id:'new',status:'queued',draft,cost,retryPolicy:{maxRetries:2}});
  assert.equal(budgetState(p).remaining,0);
  assert.throws(()=>pricePlan(p,[entry]),/exceeds/);
  assert.doesNotThrow(()=>pricePlan(p,[entry],1,'new'));
  updateCosts(p,{action:'limit',limit:2000000});
  assert.throws(()=>pricePlan(p,[entry],1,'new'),/exceeds/);
  p.jobs[0].status='failed';p.jobs[0].autoRetryError='blocked';
  p.jobArchives=[{jobs:[p.jobs.shift()]}];
  assert.equal(budgetState(p).remaining,1200000);
  assert.throws(()=>pricePlan(p,[{draft:defaultDraft(),count:1}]),/rate/);
  assert.throws(()=>updateCosts(p,{action:'limit',limit:-1}));
});

test('project rates freeze at submission and observed token usage remains an estimate',()=>{
  const p=project(),d=defaultDraft();
  const rate = {...d,action:'rate',draftMode:false,second:100000,million:20000000};
  updateCosts(p,rate);
  const [cost]=pricePlan(p,[{draft:d,count:1}]);
  updateCosts(p,{...rate,second:200000,million:10000000});
  const j={draft:d,cost,createdAt:new Date().toISOString()};
  observeUsage(j,{status:'succeeded',usage:{completion_tokens:30000}});
  assert.equal(cost.estimate,500000);assert.equal(cost.tokens,30000);
  assert.equal(attemptCost(j).value,600000);assert.equal(attemptCost(j).actual,null);
  assert.equal(quote(d,p).estimate,1000000);
});

test('reconciliation uses bounded disjoint windows, includes refunds and never zeroes a missing tag',async()=>{
  const p=project(), now=Date.now();
  p.jobs=['a','b'].map(id=>({id,draft,createdAt:new Date(now-100*86400000).toISOString(),cost:{estimate:800000,tagProject:p.id}}));
  const calls=[];
  const runway={async usage(id,start,end){
    calls.push({start,end});
    assert.ok(Date.parse(end)-Date.parse(start)<=90*86400000);
    return {resultsByTag:[{usedCredits:[{tag:'damagetake:a',amount:calls.length%2 ? 80 : -20},{tag:null,amount:54}]}]};
  }};
  for (let i=0;i<2;i++) {
    assert.equal((await syncUsage(p,runway)).matched,1);
    assert.equal(attemptCost(p.jobs[0]).actual,600000);
    assert.equal(attemptCost(p.jobs[1]).actual,null);
  }
  assert.equal(calls[0].end,calls[1].start);
  await assert.rejects(syncUsage(p,{usage:async()=>({})}),/tagged/);
  assert.equal(attemptCost(p.jobs[0]).actual,600000);
});

test('CSV escapes formulas and the leaderboard divides all attempts by passing takes',()=>{
  const jobs=[{draft:{...draft,title:'=2+3'}},{draft}];
  assert.ok(ledgerCsv(jobs,project()).includes("'=2+3"));
  const html=rankingRows([{jobs,singers:[{passes:1}],score:75,tested:1,total:1}]);
  assert.ok(html.includes('≈$1.60 / pass'));
});

async function fixture(t,fetchImpl,options={}) {
  const dataDir=await mkdtemp(path.join(os.tmpdir(),'damage-costs-'));
  const server=createServer({dataDir,envFile:path.join(dataDir,'.env'),runwayKey:'mock',apiKey:'mock',higgsfieldKey:'mock',fetchImpl,...options});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{ server.closeAllConnections();await new Promise(r=>server.close(r));await rm(dataDir,{recursive:true,force:true,maxRetries:3}); });
  const origin='http://127.0.0.1:'+server.address().port;
  const send=(route,method,data)=>fetch(origin+route,{method,headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(data)});
  const {id}=await (await send('/api/projects','POST',{name:'Costs'})).json();
  return {id,request:(suffix,body,method='POST')=>send('/api/projects/'+id+suffix,method,body)};
}

test('server guards before submitting, tags jobs, syncs idempotently, and enforces manual rerun and batch limits',async t=>{
  const tags=[];
  const {request,id}=await fixture(t,async(url,options)=>{
    if (url.endsWith('/organization/usage')) {
      assert.equal(options.headers['X-Runway-Tags'],undefined);
      assert.equal(JSON.parse(options.body).groupBy,'tag:damagetake');
      assert.deepEqual(JSON.parse(options.body).tags,['damageproject:'+id]);
      return Response.json({resultsByTag:[{usedCredits:[{tag:tags[0].split(',')[1],amount:70}]}]});
    }
    if (options.method==='GET') return Response.json({status:'FAILED'});
    tags.push(options.headers['X-Runway-Tags']);
    return Response.json({id:'mock-id'});
  });
  const limit=limit=>request('/costs',{action:'limit',limit},'PATCH');
  assert.equal((await limit(800000)).status,200);
  assert.equal((await request('/job-batches',{draft,count:1,maxRetries:1,retryOnError:true})).status,409);
  assert.equal((await request('/jobs',{...defaultDraft(),prompt:'A bird'})).status,409);
  assert.equal(tags.length,0);
  const results=await Promise.all([request('/jobs',draft),request('/jobs',draft)]);
  assert.deepEqual(results.map(r=>r.status).sort(),[201,409]);
  const job=await results.find(r=>r.status===201).json();
  assert.deepEqual(tags,['damageproject:'+id+',damagetake:'+job.id]);
  await request('/jobs/'+job.id+'/refresh',{});
  assert.equal((await request('/jobs/'+job.id+'/retry',{})).status,409);
  for(let i=0;i<2;i++) assert.equal((await (await request('/costs/runway',{})).json()).matched,1);
  const p=await (await request('',undefined,'GET')).json();
  assert.equal(budgetState(p).remaining,100000);assert.equal(p.jobs[0].cost.estimate,800000);
  assert.equal(tags.length,1);
});

test('automatic retries receive a separate tagged quote, consume their reservation, and stop at the limit',async t=>{
  const tags=[];
  const {request}=await fixture(t,async(url,options)=>{
    if (options.method==='GET') return Response.json({status:'FAILED'});
    tags.push(options.headers['X-Runway-Tags']);
    return Response.json({id:'mock-'+tags.length});
  },{generationRetryInterval:25,retryDelayMs:1});
  await request('/costs',{action:'limit',limit:1600000},'PATCH');
  assert.equal((await request('/job-batches',{draft,count:1,maxRetries:1,retryOnError:true})).status,201);
  let p;
  // Wait for the last status write as well as the outbound request before teardown.
  for(let i=0;i<100;i++) {
    p=await (await request('',undefined,'GET')).json();
    if (p.jobs.length===2 && p.jobs.every(j=>j.status==='failed')) break;
    await new Promise(r=>setTimeout(r,25));
  }
  assert.equal(p.jobs[0].status,'failed');
  assert.equal(tags.length,2);
  assert.equal(new Set(tags).size,2);
  assert.equal(p.jobs[0].retryOfJobId,p.jobs[1].id);
  assert.equal(budgetState(p).remaining,0);
});

test('BytePlus polling records token usage and a final render needs its own funded rate',async t=>{
  let submits=0;
  const {request}=await fixture(t,async(url,options)=>{
    if (url==='https://example.org/video.mp4') return new Response('mock bytes');
    if (options.method==='POST') return Response.json({id:'mock-'+(++submits)});
    return Response.json({status:'succeeded',content:{video_url:'https://example.org/video.mp4'},usage:{completion_tokens:10000}});
  });
  const d={...defaultDraft(),prompt:'A bird flies',draftMode:true,resolution:'480p'};
  const save=data=>request('/costs',data,'PATCH');
  const rate={...d,action:'rate',second:100000,million:20000000};
  assert.equal((await save(rate)).status,200);
  await save({action:'limit',limit:700000});
  const job=await (await request('/jobs',d)).json();
  const route='/jobs/'+job.id;
  const done=await (await request(route+'/refresh',{})).json();
  assert.equal(done.cost.tokens,10000);
  assert.equal(done.cost.tokenEstimate,200000);
  assert.equal((await request(route+'/finalize',{})).status,409);
  await save({...rate,draftMode:false,resolution:'1080p',second:200000});
  assert.equal((await request(route+'/finalize',{})).status,409);
  assert.equal(submits,1);
  await save({action:'limit',limit:1200000});
  const final=await (await request(route+'/finalize',{})).json();
  assert.equal(final.cost.estimate,1000000);
  assert.equal((await (await request(route+'/finalize',{})).json()).id,final.id);
  assert.equal(submits,2);
});
