import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { Store } from '../lib/store.mjs';
import { createServer } from '../server.mjs';
import { stopLog } from '../public/recording-stops.mjs';

async function fixture(t) {
  const root = await mkdtemp('/tmp/damage-stops-');
  t.after(() => rm(root,{recursive:true,force:true}));
  const store = new Store(root);
  const project = await store.create('A'), other = await store.create('B');
  const server = createServer({dataDir:root,envFile:root+'/.env',fetchImpl:assert.fail});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const origin = 'http://127.0.0.1:'+server.address().port;
  const request = (path='', body, method=body?'POST':'GET', id=project.id) =>
    fetch(origin+'/api/projects/'+id+'/'+path,{method,headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(body)});
  return {request,other,project};
}
const draft = {title:'Maya',kind:'recording',tags:'pitch',narration:'Listen',view:{mode:'composer',prompt:'E4'}};

test('stops preserve project snapshots, screenshot and original view across edits', async t => {
  const {request,project,other} = await fixture(t);
  const [s] = await (await request('recording-stops',{...draft,image:'/9j/2Q=='})).json();
  const path = 'recording-stops/'+s.id;
  assert.equal((await request(path)).headers.get('content-type'),'image/jpeg');
  assert.equal((await request(path,undefined,'GET',other.id)).status,404);
  const [edited] = await (await request(path,{revision:1,title:'Retake',recorded:true,view:{}},'PATCH')).json();
  assert.deepEqual(edited.view,draft.view);
  assert.match(stopLog('A',[edited]),/Recorded[\s\S]+Listen/);
  assert.equal((await request(path,{revision:1,title:'Old'},'PATCH')).status,409);
  assert.deepEqual(await (await request()).json(),project);
  assert.equal((await request('recording-stops',{...draft,view:{mode:'generations',jobId:'missing'}})).status,400);
});

test('all open decisions must be resolved before new project submissions', async t => {
  const {request,other} = await fixture(t);
  const pause = () => request('recording-stops',{...draft,kind:'decision'});
  await pause();
  const stops = await (await pause()).json();
  for (const s of stops) {
    for (const route of ['jobs','job-batches','jobs/a/retry','jobs/a/finalize']) {
      const response = await request(route,{});
      assert.equal(response.status,409);
      assert.match((await response.json()).error,/paused/);
    }
    assert.notEqual((await request('jobs',{},'POST',other.id)).status,409);
    assert.equal((await request('recording-stops/'+s.id,{revision:1,resolve:true},'PATCH')).status,200);
  }
  assert.notEqual((await request('jobs',{})).status,409);
});

test('scheduled retries stay pending while a decision is open', async t => {
  const root = await mkdtemp('/tmp/damage-held-');
  t.after(() => rm(root,{recursive:true,force:true}));
  const store = new Store(root), project = await store.create('Paused');
  project.jobs = [{id:'failed',status:'failed',retryPolicy:{maxRetries:1},draft:{}}];
  await store.save(project);
  const {saveStop} = await import('../lib/recording-stops.mjs');
  await saveStop(store.dir(project.id),project,{...draft,kind:'decision'});
  const server = createServer({dataDir:root,envFile:root+'/.env',generationRetryInterval:10,retryDelayMs:1,fetchImpl:assert.fail});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  await new Promise(resolve=>setTimeout(resolve,100));
  assert.deepEqual((await store.get(project.id)).jobs,project.jobs);
});
