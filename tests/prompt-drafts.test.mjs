import test from 'node:test';
import assert from 'node:assert/strict';
import { newerSavedPrompt, preferredPromptSnapshot, openSavedPromptRecord, reconcilePromptRecord, savedInputsDiffer } from '../public/prompt-drafts.mjs';
import { fingerprint } from '../public/prompt-state.mjs';
const draft = version => ({title:'Singer C#4',promptId:'prompt',sections:[{id:'section',title:'Sing',text:'Version '+version}],assetAliases:[],variables:[],templateSource:{templateId:'template',versionId:'version-'+version,version,name:'Singer'}});
const prompt = {id:'prompt',name:'Singer C#4',updatedAt:'2026-10-16T01:00:00Z',draft:draft(6)};
test('saved v6 takes precedence over older generation v2 even when its timestamp is newer', () => {
  const jobs=[{id:'take',createdAt:'2026-10-16T02:00:00Z',draft:draft(2)}];
  const selected=preferredPromptSnapshot(prompt,jobs);
  assert.equal(selected.draft.templateSource.version,6); assert.equal(selected.history,false);
  assert.equal(jobs[0].draft.templateSource.version,2);
  const newerJob={id:'new',createdAt:'2026-10-16T03:00:00Z',draft:draft(6)};
  assert.equal(preferredPromptSnapshot(prompt,[...jobs,newerJob]).history,true);
});
test('clean window drafts advance to the saved version with a recoverable copy of their old content', () => {
  const old={id:'record',promptId:'prompt',draft:draft(2),baseline:fingerprint(draft(2)),dirty:false,history:true};
  const result=reconcilePromptRecord(old,prompt);
  assert.equal(result.id,old.id); assert.equal(result.draft.templateSource.version,6);
  assert.equal(result.savedDraftBackups[0].draft.templateSource.version,2);
  assert.equal(old.draft.templateSource.version,2); assert.equal(old.savedDraftBackups,undefined);
  assert.equal(reconcilePromptRecord(result,prompt),result);
});
test('edited or explicitly opened old snapshots stay intact until latest saved is requested', () => {
  const edited={id:'record',promptId:'prompt',draft:draft(2),baseline:'previous content',dirty:true,history:false};
  assert.equal(newerSavedPrompt(prompt,edited.draft),true);
  assert.equal(reconcilePromptRecord(edited,prompt),edited);
  const history={...edited,dirty:false,explicitHistory:true};
  assert.equal(reconcilePromptRecord(history,prompt),history);
  const result=openSavedPromptRecord(edited,prompt);
  assert.equal(result.draft.templateSource.version,6); assert.equal(result.dirty,false);
  assert.deepEqual(result.savedDraftBackups[0].draft,edited.draft); assert.equal(result.savedDraftBackups[0].dirty,true);
  assert.equal(edited.draft.templateSource.version,2);
});
test('forward update detection excludes different families and local newer versions', () => {
  assert.equal(newerSavedPrompt(prompt,draft(7)),false);
  assert.equal(newerSavedPrompt(prompt,{...draft(2),templateSource:{...draft(2).templateSource,templateId:'other'}}),false);
  assert.equal(newerSavedPrompt(undefined,draft(2)),false);
  assert.deepEqual(preferredPromptSnapshot({id:'blank',name:'Blank'},[]),{draft:null,history:false});
});

test('intentional rollback remains authoritative across refresh and newer generation snapshots', () => {
  const rolledBack = { ...prompt, draft: draft(2) };
  const recent = [{id:'v6-take',createdAt:'2026-10-16T04:00:00Z',draft:draft(6)}];
  assert.equal(preferredPromptSnapshot(rolledBack,recent).draft.templateSource.version,2);
  const oldRecord = {id:'cached',promptId:'prompt',draft:draft(6),dirty:false};
  const result = reconcilePromptRecord(oldRecord,rolledBack);
  assert.equal(result.draft.templateSource.version,2); assert.equal(result.savedDraftBackups[0].draft.templateSource.version,6);
  assert.equal(reconcilePromptRecord({...oldRecord,dirty:true},rolledBack).draft.templateSource.version,6);
  assert.equal(reconcilePromptRecord({...oldRecord,explicitHistory:true},rolledBack).draft.templateSource.version,6);
});

test('template source captures the selected composer draft, preserves unsaved edits and refuses mismatched selection', async () => {
  const { captureTemplateSource } = await import('../public/prompt-drafts.mjs');
  const project={id:'project',draft:{promptId:'selected',title:'Selected older prompt',sections:[{title:'VOICE',text:'My unsaved edit'}],variables:[{name:'note',value:'C4'}],assetAliases:[{id:'pitch',assetId:'selected-audio'}]},prompts:[{id:'newest',draft:{title:'Newest unrelated prompt'}}]};
  const record={id:'window-record',promptId:'selected'};
  const source=captureTemplateSource(project,record);
  project.draft.sections[0].text='Changed later';project.draft.assetAliases[0].assetId='different-audio';
  assert.equal(source.draft.title,'Selected older prompt');assert.equal(source.draft.sections[0].text,'My unsaved edit');assert.equal(source.draft.assetAliases[0].assetId,'selected-audio');
  assert.throws(()=>captureTemplateSource(project,{id:'other-record',promptId:'newest'}),/selected prompt changed/);
});

test('template save identifies leftover text despite an unchanged version label, excluding instance values and assets', async () => {
  const { templateContentChanges } = await import('../public/prompt-drafts.mjs');
  const base = draft(6), local = structuredClone(base);
  local.sections[0].text = 'Experimental v9 wording';
  local.variables = [{ name: 'note', value: 'B4' }]; local.assetAliases = [{ id: 'pitch', assetId: 'different' }];
  assert.deepEqual(templateContentChanges(local, { draft: base }), ['Sing']);
  local.sections[0].text = base.sections[0].text;
  assert.deepEqual(templateContentChanges(local, { draft: base }), []);
  local.sections = [];
  assert.deepEqual(templateContentChanges(local, { draft: base }), ['Sing (removed)']);
});

test('template text review shows exact edited, added, removed and renamed content', async () => {
  const { templateTextDiff } = await import('../public/prompt-drafts.mjs');
  const version = { draft: { sections: [{ id: 'a', title: 'Voice', text: 'Sing {note}\nSoftly' }, { id: 'b', title: 'Removed', text: 'Old text' }] } };
  const local = { sections: [{ templateSectionId: 'a', title: 'Vocal', text: 'Sing {note}\nClearly <ah>' }, { id: 'c', title: 'Camera', text: 'Hold' }] };
  const diff = templateTextDiff(local, version);
  assert.equal(diff[0].before, 'Sing {note}\nSoftly');
  assert.equal(diff[0].after, 'Sing {note}\nClearly <ah>');
  assert.equal(diff[0].beforeTitle, 'Voice');
  assert.equal(diff[1].status, 'Added'); assert.equal(diff[2].status, 'Removed');
  assert.deepEqual(templateTextDiff(version.draft, version), []);
  assert.equal(templateTextDiff(local, null)[0].status, 'Added');
  assert.equal(templateTextDiff({ sections: [...version.draft.sections].reverse() }, version)[0].title, 'Section order');
});

test('word diff highlights changed words and preserves exact source text', async () => {
  const { highlightTextDiff } = await import('../public/prompt-drafts.mjs');
  for (const [before, after] of [['Sing softly on C4.', 'Sing clearly on D4.'], ['', '<ah> {note}'], ['Remove me', ''], ['Same\ntext', 'Same\ntext'], ['ɑː on C4', 'ɑː on D4'], ['word '.repeat(1200), 'word '.repeat(1200) + 'new']]) {
    const result = highlightTextDiff(before, after);
    assert.equal(result.before.map(s => s.text).join(''), before);
    assert.equal(result.after.map(s => s.text).join(''), after);
  }
  const result = highlightTextDiff('Sing softly on C4.', 'Sing clearly on D4.');
  assert.deepEqual(result.before.filter(s => s.changed).map(s => s.text), ['softly', 'C4']);
  assert.deepEqual(result.after.filter(s => s.changed).map(s => s.text), ['clearly', 'D4']);
  assert.deepEqual(highlightTextDiff('Same', 'Same').after, [{text:'Same',changed:false}]);
});
test('saved prompt names override stale cached titles without losing dirty content',()=>{
 const renamed={...prompt,name:'C#4 — Marek'};
 const record={draft:draft(6),dirty:true,baseline:'original',explicitHistory:false};record.draft.sections[0].text='Unsaved text';
 const next=reconcilePromptRecord(record,renamed);
 assert.equal(next.draft.title,renamed.name);assert.equal(next.draft.sections[0].text,'Unsaved text');assert.equal(next.dirty,true);assert.equal(next.baseline,'original');assert.equal(record.draft.title,'Singer C#4');
 assert.equal(preferredPromptSnapshot(renamed,[]).draft.title,renamed.name);
 const historical={...record,explicitHistory:true};assert.equal(reconcilePromptRecord(historical,renamed).draft.title,'Singer C#4');
});

test('newer saved variable and guide changes refresh clean drafts but preserve dirty drafts',()=>{
 const saved={...prompt,draftUpdatedAt:'2026-10-27',draft:{...draft(6),variables:[{name:'note',value:'A#4'}]}};
 const record={draft:draft(6),updatedAt:'2026-10-26',dirty:false};assert.equal(reconcilePromptRecord(record,saved).draft.variables[0].value,'A#4');assert.equal(reconcilePromptRecord({...record,dirty:true},saved).draft.variables.length,0);
});

test('saved section edits initialize clean blank browser drafts while preserving local edits and explicit history',()=>{
 const saved={...prompt,draftUpdatedAt:'2026-10-27',draft:{...draft(6),templateSource:undefined}};
 const blank={draft:{...saved.draft,sections:[]},updatedAt:'2026-10-26',dirty:false};
 assert.deepEqual(reconcilePromptRecord(blank,saved).draft.sections,saved.draft.sections);
 assert.equal(reconcilePromptRecord({...blank,dirty:true},saved).draft.sections.length,0);
 assert.equal(reconcilePromptRecord({...blank,explicitHistory:true},saved).draft.sections.length,0);
 const current={...blank,draft:saved.draft};assert.equal(reconcilePromptRecord(current,saved),current);
 assert.equal(savedInputsDiffer(saved,blank.draft,fingerprint(saved.draft)),false);
 assert.equal(savedInputsDiffer(saved,blank.draft,fingerprint(blank.draft)),true);
});

test('large draft books migrate only after durable commit, preserving windows, backups and recovery', async () => {
  const { createDraftStorage } = await import('../public/prompt-drafts.mjs');
  const key='damage-drafts:window:project', backup=key+':recovered-before-isolation';
  const large=JSON.stringify([{draft:{sections:[{text:'x'.repeat(6*1024*1024)}]},dirty:true}]);
  const legacy={ [key]:large, [backup]:'backup', setting:'keep', getItem(k){return this[k]??null;}, removeItem(k){delete this[k];} };
  const data=new Map();
  const store=createDraftStorage(legacy,{entries:async()=>[],put:async(k,v)=>{assert.equal(legacy.getItem(k),v);data.set(k,v);}});
  await store.init(); assert.equal(legacy[key],undefined); assert.equal(legacy.setting,'keep');
  assert.equal(store.getItem(key),large);assert.equal(data.get(backup),'backup');
  const restored=createDraftStorage(legacy,{entries:async()=>[...data],put:async()=>{}});await restored.init();assert.equal(restored.getItem(key),large);
});

test('draft save failures preserve source and in-memory edits, surface failure, and retry without poisoning the queue', async()=>{
  const {createDraftStorage}=await import('../public/prompt-drafts.mjs');
  const key='damage-drafts:w:p'; let fail=true, errors=0, saved=0;
  const legacy={ [key]:'original',getItem(k){return this[k]??null;},removeItem(k){delete this[k];} };
  const data=new Map();const backend={entries:async()=>[],put:async(k,v)=>{if(fail)throw new Error('disk full');data.set(k,v);}};
  const store=createDraftStorage(legacy,backend,()=>errors++,()=>saved++);
  await assert.rejects(store.init(),/disk full/);assert.equal(legacy[key],'original');
  store.setItem(key,'new edits');await assert.rejects(store.flush(),/disk full/);assert.equal(errors,1);assert.equal(legacy[key],'original');
  fail=false;store.setItem(key,'new edits');await store.flush();assert.equal(data.get(key),'new edits');assert.equal(store.getItem(key),'new edits');assert.equal(saved,1);assert.equal(legacy[key],undefined);
});

test('template editing drafts remain selectable after refresh without mixing archived prompts', async () => {
  const { restorableDraftRecords } = await import('../public/prompt-drafts.mjs');
  const template = { id: 'editing', promptId: null, templateEdit: { versionId: 'v1', name: 'Choir' }, draft: { sections: [{text: 'Locally edited'}] }, dirty: true };
  const records = JSON.parse(JSON.stringify([template, {id:'active',promptId:'a'}, {id:'archived',promptId:'b'}]));
  const restored = restorableDraftRecords(records, [{id:'a'}, {id:'b',archivedAt:'2026-11-27'}]);
  assert.deepEqual(restored.map(r => r.id), ['editing','active']);
  assert.equal(restored[0].draft.sections[0].text, 'Locally edited');
});

test('older hidden template editing copies are recovered with their local edits', async () => {
  const { restorableDraftRecords } = await import('../public/prompt-drafts.mjs');
  const record = {id:'old-copy',promptId:null,history:false,draft:{title:'Choir',templateSource:{name:'Choir',versionId:'v1'},sections:[{text:'Unsaved edit'}]}};
  assert.equal(restorableDraftRecords([record],[])[0].templateEdit.versionId,'v1');
  assert.equal(record.draft.sections[0].text,'Unsaved edit');
});

test('saved-update notice disappears when current inputs match saved despite a stale baseline', () => {
  const original = draft(2), current = draft(6);
  const saved = {...prompt, draftUpdatedAt:'2026-11-27', draft:structuredClone(current)};
  assert.equal(savedInputsDiffer(saved,current,fingerprint(original)),false);
  const reordered = Object.fromEntries(Object.entries(current).reverse());
  reordered.sections = current.sections.map(s=>Object.fromEntries(Object.entries(s).reverse()));
  assert.equal(savedInputsDiffer(saved,reordered,fingerprint(original)),false);
  const local = structuredClone(current);local.sections[0].text='My separate local edit';
  assert.equal(savedInputsDiffer(saved,local,fingerprint(original)),true);
  assert.equal(savedInputsDiffer(saved,local,fingerprint(current)),false);
  for (const change of [d=>d.variables=[{name:'note',value:'D4'}], d=>d.seed=42, d=>d.assetAliases=[{id:'pitch',assetId:'other'}]]) {
    const changed = structuredClone(current); change(changed);
    assert.equal(savedInputsDiffer({...saved,draft:changed},current,fingerprint(current)),true);
  }
});

test('saved-update notices normalize implicit seed behavior from older saved drafts', () => {
  const savedDraft = {...draft(6), seed:-1};
  const saved = {...prompt,draftUpdatedAt:'2026-11-27',draft:savedDraft};
  const current = {...savedDraft, seedMode:'random'};
  assert.equal(savedInputsDiffer(saved,current,fingerprint(draft(2))),false);
  saved.draft.seed=42; current.seed=42;current.seedMode='fixed';
  assert.equal(savedInputsDiffer(saved,current,fingerprint(draft(2))),false);
  current.seedMode='sequence';assert.equal(savedInputsDiffer(saved,current,fingerprint(draft(2))),true);
});
