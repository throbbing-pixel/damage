import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {Store} from '../lib/store.mjs';
import {createServer} from '../server.mjs';
import {createPromptGroup,updatePromptGroup} from '../lib/prompt-groups.mjs';
import {promptGroupState} from '../public/project-prompts.mjs';

test('groups snapshot active prompts, add members idempotently, and toggle without touching content or history',()=>{
 const p={prompts:[{id:'a',name:'A',draft:{prompt:'A'}},{id:'b',name:'B',archivedAt:'old',draft:{prompt:'B'}},{id:'deleted',deletedAt:'old'}],jobs:[{id:'take'}]};
 const {group}=createPromptGroup(p,{name:'Baseline',activeOnly:true});assert.deepEqual(group.promptIds,['a']);
 updatePromptGroup(p,group.id,{addPromptIds:['a','b']});assert.deepEqual(group.promptIds,['a','b']);
 assert.deepEqual(promptGroupState(group,p.prompts),{total:2,active:1,checked:false,mixed:true});
 const original=structuredClone(p);
 updatePromptGroup(p,group.id,{active:false});assert.equal(p.prompts.filter(q=>!q.archivedAt&&!q.deletedAt).length,0);
 updatePromptGroup(p,group.id,{active:true});assert.equal(promptGroupState(group,p.prompts).checked,true);
 assert.deepEqual(p.prompts.map(q=>q.draft),original.prompts.map(q=>q.draft));assert.deepEqual(p.jobs,original.jobs);
 const before=structuredClone(p);
 assert.throws(()=>updatePromptGroup(p,group.id,{name:'Changed',addPromptIds:['foreign'],active:false}),/not in this project/);
 assert.deepEqual(p,before);
 assert.throws(()=>createPromptGroup(p,{name:'baseline',promptIds:['a']}),/already exists/);
 assert.throws(()=>createPromptGroup(p,{name:'Empty',promptIds:[]}),/Choose/);
});

test('group API persists membership and activation and rejects cross-project prompts atomically',async t=>{
 const root=await mkdtemp('/tmp/damage-groups-test-');t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root),p=await store.create('Groups'),foreign=await store.create('Other');
 const a=crypto.randomUUID(),b=crypto.randomUUID(),f=crypto.randomUUID();p.prompts=[{id:a,name:'A',draft:structuredClone(p.draft)},{id:b,name:'B',draft:structuredClone(p.draft)}];foreign.prompts=[{id:f,name:'Foreign'}];p.jobs=[{id:'recorded-take',draft:structuredClone(p.draft)}];await store.save(p);await store.save(foreign);
 const server=createServer({dataDir:root,envFile:root+'/no.env',fetchImpl:()=>assert.fail('No external calls')});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const origin=`http://127.0.0.1:${server.address().port}`,base=`/api/projects/${p.id}`;
 const req=async(path,method='GET',data)=>{const r=await fetch(origin+base+path,{method,headers:{Origin:origin,'Content-Type':'application/json'},...(data?{body:JSON.stringify(data)}:{})});return {status:r.status,data:await r.json()};};
 const created=await req('/prompt-groups','POST',{name:'All active',activeOnly:true});assert.equal(created.status,201);const id=created.data.group.id;
 assert.deepEqual((await req('/prompt-groups')).data[0].promptIds,[a,b]);
 const before=await store.get(p.id);
 assert.equal((await req('/prompt-groups/'+id,'PATCH',{addPromptIds:[f],active:false})).status,404);assert.deepEqual(await store.get(p.id),before);
 assert.equal((await req('/prompt-groups/'+id,'PATCH',{active:false})).data.prompts.length,2);
 assert((await store.get(p.id)).prompts.every(q=>q.archivedAt));
 await req('/prompt-groups/'+id,'PATCH',{active:true});const saved=await store.get(p.id);assert(saved.prompts.every(q=>!q.archivedAt));assert.deepEqual(saved.jobs,p.jobs);
 assert.equal((await req('/prompt-groups/'+crypto.randomUUID(),'PATCH',{active:false})).status,404);
 const copy=await req('/prompts/'+a+'/duplicate','POST',{name:'A — test',archived:true});assert.equal(copy.status,201);assert.equal(copy.data.draft.title,'A — test');assert(copy.data.archivedAt);assert.notEqual(copy.data.id,a);
 assert.deepEqual((await store.get(p.id)).jobs,p.jobs);
 assert.equal((await req('/prompts/'+a+'/duplicate','POST',{name:'A — test',archived:true})).status,409);
});
