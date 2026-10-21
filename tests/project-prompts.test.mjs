import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { Store } from '../lib/store.mjs';
import { createServer } from '../server.mjs';
import { defaultDraft } from '../lib/domain.mjs';
import { isActivePrompt, selectPromptRange } from '../public/project-prompts.mjs';
import { instantiateTemplate } from '../public/variables.mjs';
import { previewTemplateUpdates } from '../lib/template-updates.mjs';
const id=()=>crypto.randomUUID();
test('active prompts exclude archived/deleted records and management supports Command/Ctrl toggles and Shift ranges',()=>{
  const rows=[{id:'a'},{id:'b',archivedAt:'now'},{id:'c'},{id:'d',deletedAt:'now'}];
  assert.deepEqual(rows.filter(isActivePrompt).map(p=>p.id),['a','c']);
  let selected=selectPromptRange(rows,[],null,'a');
  selected=selectPromptRange(rows,selected.selected,selected.anchor,'c',{shiftKey:true});assert.deepEqual(selected.selected,['a','b','c']);
  selected=selectPromptRange(rows,selected.selected,selected.anchor,'b',{metaKey:true});assert.deepEqual(selected.selected,['a','c']);
  selected=selectPromptRange(rows,selected.selected,selected.anchor,'d',{ctrlKey:true});assert.deepEqual(selected.selected,['a','c','d']);
  selected=selectPromptRange(rows,selected.selected,selected.anchor,'b');assert.deepEqual(selected.selected,['b']);
});
async function fixture(t){
 const root=await mkdtemp('/tmp/damage-project-prompts-');t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root),server=createServer({dataDir:root,envFile:root+'/.env',fetchImpl:()=>{throw new Error('No provider requests expected');}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const origin=`http://127.0.0.1:${server.address().port}`;
 const req=async(route,data,method='POST')=>{const r=await fetch(origin+route,{method,headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(data)});return {status:r.status,data:await r.json()};};
 const p=await store.create('Choir'),foreign=await store.create('Other');
 const base={id:id(),templateId:id(),version:9,name:'Aahhh',referenceInputs:[],draft:{...defaultDraft(),sections:[{id:id(),title:'VOICE',text:'Sing {note}'}],referenceMode:'asset-aliases',assetAliases:[],variables:[{name:'note',type:'text',required:true,value:'C4',defaultValue:'C4'}]}};
 p.templates=[base];p.prompts=['C4','D4','E4'].map(name=>{const promptId=id();return {id:promptId,name,draft:{...instantiateTemplate(base,name,{note:name}),promptId}};});
 p.jobs=[{id:id(),status:'succeeded',assetId:'video',draft:structuredClone(p.prompts[0].draft)}];
 await store.save(p);foreign.prompts=[{id:id(),name:'Foreign'}];await store.save(foreign);return {store,p,base,foreign,req,route:`/api/projects/${p.id}`};
}
test('bulk archive/restore preserves prompt content, takes and project boundaries atomically',async t=>{
 const f=await fixture(t),before=structuredClone(f.p);
 assert.equal((await f.req(`${f.route}/prompt-status`,{promptIds:[f.p.prompts[0].id,f.foreign.prompts[0].id],archived:true},'PATCH')).status,404);
 assert.deepEqual((await f.store.get(f.p.id)).prompts,before.prompts);
 let result=await f.req(`${f.route}/prompt-status`,{promptIds:f.p.prompts.slice(0,2).map(p=>p.id),archived:true},'PATCH');assert.equal(result.status,200);
 let saved=await f.store.get(f.p.id);assert.equal(saved.prompts.filter(isActivePrompt).length,1);assert.deepEqual(saved.jobs,before.jobs);assert.deepEqual(saved.prompts[0].draft,before.prompts[0].draft);
 result=await f.req(`${f.route}/prompt-status`,{promptIds:[f.p.prompts[0].id],archived:false},'PATCH');assert.equal(result.status,200);
 saved=await f.store.get(f.p.id);assert.equal(saved.prompts.filter(isActivePrompt).length,2);assert.equal(saved.prompts[0].archivedAt,undefined);
 assert.equal((await f.req(`${f.route}/prompt-status`,{promptIds:[],archived:true},'PATCH')).status,400);
 assert.equal((await f.req(`${f.route}/prompt-status`,{promptIds:[f.p.prompts[0].id,f.p.prompts[0].id],archived:true},'PATCH')).status,400);
});
test('next version uses the latest family version, rejects stale saves and supports separate templates',async t=>{
 const f=await fixture(t),body={name:f.base.name,draft:f.base.draft,referenceInputs:[],nextVersion:true,templateId:f.base.templateId,expectedVersionId:f.base.id};
 const saved=await f.req(`${f.route}/templates`,body);assert.equal(saved.status,201);assert.equal(saved.data.version,10);assert.equal(saved.data.name,'Aahhh');assert.equal(saved.data.templateId,f.base.templateId);
 assert.equal((await f.req(`${f.route}/templates`,body)).status,409);
 assert.equal((await f.req(`${f.route}/templates`,{...body,nextVersion:false})).status,409);
 const separate=await f.req(`${f.route}/templates`,{name:'New family',draft:f.base.draft,nextVersion:false});assert.equal(separate.status,201);assert.equal(separate.data.version,1);assert.notEqual(separate.data.templateId,f.base.templateId);
});
test('active-only template previews exclude archived prompts and stale activation changes invalidate approval',async t=>{
 const f=await fixture(t),target={...structuredClone(f.base),id:id(),version:10};target.draft.sections[0].text='Sing {note} with clear ahh';
 f.p.templates.unshift(target);await f.store.save(f.p);
 const plan={templateVersionId:target.id,activeOnly:true,items:f.p.prompts.map(p=>({promptId:p.id}))};
 const preview=await f.req(`${f.route}/template-updates`,plan);assert.equal(preview.data.valid,true);assert.equal(preview.data.items.length,3);
 await f.req(`${f.route}/prompt-status`,{promptIds:[f.p.prompts[0].id],archived:true},'PATCH');
 assert.equal((await f.req(`${f.route}/template-updates`,{...plan,dryRun:false,previewToken:preview.data.previewToken})).status,400);
 const p=await f.store.get(f.p.id);assert.throws(()=>previewTemplateUpdates(p,plan),/archived/);
 const activePlan={...plan,items:p.prompts.filter(isActivePrompt).map(p=>({promptId:p.id}))};
 const activePreview=await f.req(`${f.route}/template-updates`,activePlan);assert.equal(activePreview.data.items.length,2);
 const applied=await f.req(`${f.route}/template-updates`,{...activePlan,dryRun:false,previewToken:activePreview.data.previewToken});assert.equal(applied.status,200);
 const saved=await f.store.get(f.p.id);assert.equal(saved.prompts[0].draft.templateSource.version,9);assert.equal(saved.prompts[1].draft.templateSource.version,10);assert.equal(saved.prompts[1].draft.variables[0].value,'D4');assert.deepEqual(saved.jobs,f.p.jobs);
});
test('template deletion is reversible and preserves prompt ancestry, numbering and generation history',async t=>{
 const f=await fixture(t),original=structuredClone(f.p);
 const target={...structuredClone(f.base),id:id(),version:10};target.draft.sections[0].text='Sing {note} clearly';f.p.templates.unshift(target);await f.store.save(f.p);
 const deleted=await f.req(`${f.route}/templates/${f.base.id}`,undefined,'DELETE');assert.equal(deleted.status,200);assert.ok(deleted.data.deletedAt);
 const visible=await f.req(`${f.route}/templates`,undefined,'GET');assert.deepEqual(visible.data.map(v=>v.id),[target.id]);
 const all=await f.req(`${f.route}/templates?includeDeleted=true`,undefined,'GET');assert.equal(all.data.length,2);
 assert.equal((await f.req(`${f.route}/prompts`,{name:'Blocked',templateVersionId:f.base.id,values:{note:'C4'}})).status,404);
 const plan={templateVersionId:target.id,activeOnly:true,items:f.p.prompts.map(p=>({promptId:p.id}))};
 const preview=await f.req(`${f.route}/template-updates`,plan);assert.equal(preview.data.valid,true); // Deleted base remains available for ancestry/merging.
 assert.equal((await f.req(`${f.route}/templates/${id()}`,undefined,'DELETE')).status,404);
 const saved=await f.store.get(f.p.id);assert.deepEqual(saved.prompts,original.prompts);assert.deepEqual(saved.jobs,original.jobs);assert.deepEqual(saved.templates.find(v=>v.id===f.base.id).draft,f.base.draft);
 assert.equal((await f.req(`${f.route}/templates/${f.base.id}`,{deleted:false},'PATCH')).status,200);
 assert.equal((await f.req(`${f.route}/templates`,undefined,'GET')).data.length,2);
 await f.req(`${f.route}/templates/${target.id}`,undefined,'DELETE');
 assert.equal((await f.req(`${f.route}/template-updates`,{...plan,templateVersionId:target.id})).status,404);
 const next=await f.req(`${f.route}/templates`,{name:f.base.name,draft:f.base.draft,nextVersion:true,templateId:f.base.templateId,expectedVersionId:target.id});assert.equal(next.status,201);assert.equal(next.data.version,11);
});

test('already-current prompts are harmless skips, including mixed and all-current update plans',async t=>{
 const f=await fixture(t),target={...structuredClone(f.base),id:id(),version:10};target.draft.sections[0].text='Sing {note} clearly';
 f.p.templates.unshift(target);f.p.prompts[0].draft=instantiateTemplate(target,'C4',{note:'C4'});f.p.prompts[0].draft.promptId=f.p.prompts[0].id;await f.store.save(f.p);
 const plan={templateVersionId:target.id,activeOnly:true,items:f.p.prompts.map(p=>({promptId:p.id}))};
 const preview=await f.req(`${f.route}/template-updates`,plan);assert.equal(preview.data.valid,true);assert.equal(preview.data.errors.length,0);assert.equal(preview.data.items.length,2);assert.equal(preview.data.skipped[0].promptId,f.p.prompts[0].id);
 const applied=await f.req(`${f.route}/template-updates`,{...plan,dryRun:false,previewToken:preview.data.previewToken});assert.equal(applied.data.updated.length,2);
 const saved=await f.store.get(f.p.id);assert.equal(saved.promptRevisions.length,2);assert.deepEqual(saved.prompts[0].draft,f.p.prompts[0].draft);
 const allCurrent=await f.req(`${f.route}/template-updates`,plan);assert.equal(allCurrent.data.valid,true);assert.equal(allCurrent.data.items.length,0);assert.equal(allCurrent.data.skipped.length,3);assert.deepEqual(allCurrent.data.errors,[]);
});

test('saving a template uses the supplied selected prompt rather than the latest stored project draft',async t=>{
 const f=await fixture(t),selected=structuredClone(f.p.prompts[0].draft);
 selected.sections[0].text='Selected C4 prompt with local edits';f.p.draft=structuredClone(f.p.prompts[2].draft);f.p.draft.sections[0].text='Most recent E4 content';await f.store.save(f.p);
 const saved=await f.req(`${f.route}/templates`,{name:'Selected source snapshot',nextVersion:false,draft:selected,referenceInputs:[]});assert.equal(saved.status,201);
 assert.equal(saved.data.draft.title,'C4');assert.equal(saved.data.draft.sections[0].text,'Selected C4 prompt with local edits');assert.equal(saved.data.draft.variables[0].value,'C4');
 assert.equal((await f.store.get(f.p.id)).draft.sections[0].text,'Most recent E4 content');
});
