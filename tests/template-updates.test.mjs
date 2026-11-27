import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { defaultDraft } from '../lib/domain.mjs';
import { instantiateTemplate } from '../public/variables.mjs';
import { mergeTemplateDraft } from '../lib/template-updates.mjs';
import { Store } from '../lib/store.mjs';
import { createServer } from '../server.mjs';
const id = () => crypto.randomUUID();
function versions() {
  const base = { id: id(), templateId: id(), version: 1, name: 'Singer', draft: { ...defaultDraft(), referenceMode: 'asset-aliases', assetAliases: [], sections: [{ id: id(), title: 'PERFORMANCE', text: 'Sing C4 with {note}.' }], variables: [{ name: 'note', type: 'list', options: ['C4', 'D4'], required: true, value: 'C4', defaultValue: 'C4' }] } };
  const target = structuredClone(base); target.id = id(); target.version = 2; target.draft.sections[0].text = 'Sing only {note}.';
  return { base, target };
}
test('template updates merge inherited text, preserve instance media, values and settings, never mutate snapshots', () => {
  const { base, target } = versions();
  const local = instantiateTemplate(base, 'D singer', { note: 'D4' }); local.seed = 123;
  local.assetAliases = [{ id: 'voice', assetId: 'singer-two', source: 'local' }];
  const before = structuredClone(local), result = mergeTemplateDraft(local, base, target);
  assert.equal(result.conflicts.length, 0); assert.equal(result.draft.sections[0].text, 'Sing only {note}.');
  assert.match(result.expandedPrompt, /D4/); assert.doesNotMatch(result.expandedPrompt, /C4/);
  assert.deepEqual(result.draft.assetAliases, local.assetAliases); assert.equal(result.draft.seed, 123);
  assert.equal(result.draft.sections[0].id, local.sections[0].id); assert.deepEqual(local, before);
  assert.equal(result.draft.templateSource.version, 2);
});
test('independent edits require explicit conflict choices and preserve added local sections', () => {
  const { base, target } = versions(), local = instantiateTemplate(base, 'D singer', { note: 'D4' });
  local.sections[0].text = 'My edit {note}'; local.sections.push({ id: id(), title: 'Local', text: 'Keep me' });
  const result = mergeTemplateDraft(local, base, target); assert.equal(result.conflicts.length, 1);
  assert.equal(result.draft.sections[0].text, 'My edit {note}');
  const key = result.conflicts[0].key;
  assert.equal(mergeTemplateDraft(local, base, target, { [key]: 'keep' }).draft.sections[0].text, 'My edit {note}');
  const updated = mergeTemplateDraft(local, base, target, { [key]: 'template' });
  assert.equal(updated.draft.sections[0].text, target.draft.sections[0].text); assert.equal(updated.draft.sections[1].text, 'Keep me');
});
test('legacy instances align unique section headings and flag ambiguous ancestry conservatively', () => {
  const { base, target } = versions(), local = instantiateTemplate(base, 'Singer', { note: 'C4' });
  delete local.sections[0].templateSectionId;
  assert.equal(mergeTemplateDraft(local, base, target).draft.sections[0].text, target.draft.sections[0].text);
  local.sections[0].title = 'Renamed'; local.sections[0].text = 'Independent';
  assert.equal(mergeTemplateDraft(local, base, target).conflicts[0].key, 'legacy-sections');
});
test('changed linked text detaches its section without modifying source references or unchanged linked content', () => {
  const { base, target } = versions(), local = instantiateTemplate(base, 'Singer', { note: 'C4' });
  local.sections[0].elementBindingId = 'binding'; local.sections[0].elementSectionId = 'source-section';
  local.assetAliases = [{ id: 'voice', source: 'local', assetId: '', bindingId: 'binding', elementLinked: true }];
  const result = mergeTemplateDraft(local, base, target);
  assert.equal(result.draft.sections[0].elementLinked, false);
  assert.deepEqual(result.draft.assetAliases[0].detachedSectionIds, ['source-section']);
  assert.equal(local.assetAliases[0].elementLinked, true);
});
test('added/deleted sections merge without template options constraining prompt values', () => {
  const { base, target } = versions(), local = instantiateTemplate(base, 'Singer', { note: 'C4' });
  target.draft.sections.push({ id: id(), title: 'New', text: 'New section' });
  assert.equal(mergeTemplateDraft(local, base, target).draft.sections.length, 2);
  const removed = structuredClone(target); removed.draft.sections = [];
  assert.equal(mergeTemplateDraft(local, base, removed).draft.sections.length, 0);
  local.variables[0].value = 'D4'; target.draft.variables[0].options = ['C4'];
  assert.deepEqual(mergeTemplateDraft(local, base, target).draft.variables, local.variables);
});
test('bulk updates preview without writes, require token and conflict resolution, retain prior drafts and generations', async t => {
  const root = await mkdtemp('/tmp/damage-template-updates-'); t.after(() => rm(root, { recursive: true, force: true }));
  const server = createServer({ dataDir: root, envFile: root + '/.env', fetchImpl: () => assert.fail('No provider calls') });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const req = async (route, method = 'GET', data) => {
    const r = await fetch(origin + route, { method, headers: { Origin: origin, 'Content-Type': 'application/json' }, ...(data ? { body: JSON.stringify(data) } : {}) }); return { status: r.status, data: await r.json() };
  };
  const project = (await req('/api/projects', 'POST', { name: 'Test' })).data, path = `/api/projects/${project.id}`;
  const { base, target } = versions();
  const v1 = (await req(path + '/templates', 'POST', { name: base.name, draft: base.draft, changeNotes: 'Original singer template.' })).data;
  const p = (await req(path + '/prompts', 'POST', { name: 'D singer', templateVersionId: v1.id, values: { note: 'D4' } })).data;
  const v2 = (await req(path + '/templates', 'POST', { name: base.name, draft: target.draft, changeNotes: 'Replaced literal C4 with {note} so each singer uses its assigned pitch.' })).data;
  const savedVersions = (await req(path + '/templates')).data;
  assert.equal(savedVersions[0].changeNotes, v2.changeNotes); assert.equal(savedVersions[1].changeNotes, 'Original singer template.');
  const agent = (await req(`/api/agent/v1/projects/${project.id}`)).data;
  assert.equal(agent.templates[0].changeNotes, v2.changeNotes);
  assert.equal((await req(path + '/templates', 'POST', { name: base.name, draft: target.draft, changeNotes: 'x'.repeat(4001) })).status, 400);
  const store = new Store(root), seeded = await store.get(project.id);
  seeded.jobs = [{ id: id(), status: 'succeeded', draft: structuredClone(p.draft) }]; await store.save(seeded);
  const history = structuredClone(seeded.jobs);
  const plan = { templateVersionId: v2.id, items: [{ promptId: p.id, draft: p.draft }] };
  const preview = await req(path + '/template-updates', 'POST', plan);
  assert.equal(preview.status, 200); assert.equal(preview.data.valid, true);
  assert.equal((await req(path)).data.prompts[0].draft.templateSource.version, 1);
  assert.equal((await req(path + '/template-updates', 'POST', { ...plan, dryRun: false, previewToken: 'invalid' })).status, 409);
  const result = await req(path + '/template-updates', 'POST', { ...plan, dryRun: false, previewToken: preview.data.previewToken });
  assert.equal(result.status, 200); assert.equal(result.data.updated[0].draft.templateSource.version, 2);
  const saved = (await req(path)).data;
  assert.equal(saved.promptRevisions.length, 1); assert.deepEqual(saved.promptRevisions[0].draft, p.draft); assert.deepEqual(saved.jobs, history);
  assert.equal((await req(path + '/template-updates', 'POST', { ...plan, dryRun: false, previewToken: preview.data.previewToken })).status, 409);
  plan.items[0].draft.sections[0].text = 'My changed text';
  const conflict = await req(path + '/template-updates', 'POST', plan);
  assert.equal(conflict.data.valid, false); assert.equal(conflict.data.items[0].conflicts.length, 1);
  assert.equal((await req(path + '/template-updates', 'POST', { ...plan, dryRun: false, previewToken: conflict.data.previewToken })).status, 409);
  const rollback = { templateVersionId: v1.id, items: [{ promptId: p.id }] };
  assert.equal((await req(path + '/template-updates', 'POST', rollback)).data.valid, false);
  rollback.allowRollback = true;
  const backPreview = (await req(path + '/template-updates', 'POST', rollback)).data;
  assert.equal(backPreview.valid, true); assert.equal(backPreview.items[0].fromVersion, 2);
  assert.equal(backPreview.items[0].draft.variables[0].value, 'D4');
  const restored = await req(path + '/template-updates', 'POST', { ...rollback, dryRun: false, previewToken: backPreview.previewToken });
  assert.equal(restored.status, 200); assert.equal(restored.data.updated[0].draft.templateSource.version, 1);
  const afterRollback = (await req(path)).data;
  assert.equal(afterRollback.promptRevisions.length, 2); assert.equal(afterRollback.promptRevisions[1].draft.templateSource.version, 2);
  assert.deepEqual(afterRollback.jobs, history); assert.deepEqual(afterRollback.templates, savedVersions);
  const forward = { templateVersionId: v2.id, items: [{ promptId: p.id }] };
  const forwardPreview = (await req(path + '/template-updates', 'POST', forward)).data;
  assert.equal(forwardPreview.valid, true);
  assert.equal((await req(path + '/template-updates', 'POST', { ...forward, dryRun: false, previewToken: forwardPreview.previewToken })).data.updated[0].draft.templateSource.version, 2);

});
test('template order updates and local reorders use three-way resolution', () => {
  const { base, target } = versions();
  base.draft.sections.push({ id: id(), title: 'Sound', text: 'Quiet' }, { id: id(), title: 'End', text: 'Hold' });
  target.draft.sections = structuredClone(base.draft.sections).reverse();
  const local = instantiateTemplate(base, 'Singer', { note: 'C4' });
  assert.deepEqual(mergeTemplateDraft(local, base, target).draft.sections.map(s => s.title), ['End', 'Sound', 'PERFORMANCE']);
  [local.sections[0], local.sections[1]] = [local.sections[1], local.sections[0]];
  const result = mergeTemplateDraft(local, base, target);
  assert.equal(result.conflicts[0].key, 'section-order');
  assert.deepEqual(mergeTemplateDraft(local, base, target, { 'section-order': 'keep' }).draft.sections.map(s => s.title), ['Sound', 'PERFORMANCE', 'End']);
});
test('bulk preview validates twelve separate note instances without changing jobs or source templates', async () => {
  const { base, target } = versions();
  const { previewTemplateUpdates } = await import('../lib/template-updates.mjs');
  const prompts = Array.from({length:12}, (_, i) => { const promptId = id(); const draft = instantiateTemplate(base, `Singer ${i}`, { note: i % 2 ? 'D4' : 'C4' }); draft.promptId = promptId; return {id:promptId, name:draft.title, draft}; });
  const project = {templates:[target,base],prompts,jobs:[{id:id(),draft:structuredClone(prompts[0].draft),status:'succeeded'}]};
  const original = structuredClone(project);
  const result = previewTemplateUpdates(project,{templateVersionId:target.id,items:prompts.map(p => ({promptId:p.id}))});
  assert.equal(result.valid,true); assert.equal(result.items.length,12);
  assert.deepEqual(result.items.map(x => x.draft.variables[0].value),prompts.map(p => p.draft.variables[0].value));
  assert.deepEqual(project, original);
});
test('legacy duplicate Reference Roles headings match exact snippets before heading fallback', () => {
  const { base, target } = versions();
  base.draft.sections = [{id:id(),title:'REFERENCE ROLES',text:'@one is first'}, {id:id(),title:'REFERENCE ROLES',text:'@two is second'}];
  target.draft.sections = structuredClone(base.draft.sections); target.draft.sections[0].text = '@one revised';
  const local = instantiateTemplate(base, 'Singer', { note: 'C4' }); local.sections.forEach(s => delete s.templateSectionId);
  const result = mergeTemplateDraft(local, base, target);
  assert.equal(result.conflicts.length,0); assert.equal(result.draft.sections[0].text,'@one revised');
  assert.equal(result.draft.sections[1].text,'@two is second');
});

test('reapplying a labeled version checks actual content and requires explicit choices for drift', async () => {
  const { previewTemplateUpdates } = await import('../lib/template-updates.mjs');
  const { base } = versions(), promptId = id();
  base.draft.sections.push({ id: id(), title: 'SOUND', text: 'Original sound' });
  const draft = instantiateTemplate(base, 'Italian boy', { note: 'D4' }); draft.promptId = promptId;
  draft.sections[1].text = 'Text left over from a later experiment';
  const project = { templates: [base], prompts: [{ id: promptId, name: draft.title, draft }], jobs: [] };
  const original = structuredClone(project);
  const input = { templateVersionId: base.id, items: [{ promptId }] };
  const preview = previewTemplateUpdates(project, input);
  assert.equal(preview.valid, false); assert.equal(preview.skipped.length, 0);
  assert.equal(preview.items[0].conflicts.length, 1);
  const key = preview.items[0].conflicts[0].key;
  const fixed = previewTemplateUpdates(project, { ...input, items: [{ promptId, choices: { [key]: 'template' } }] });
  assert.equal(fixed.valid, true); assert.equal(fixed.items[0].draft.sections[1].text, 'Original sound');
  assert.equal(fixed.items[0].draft.variables[0].value, 'D4');
  const kept = previewTemplateUpdates(project, { ...input, items: [{ promptId, choices: { [key]: 'keep' } }] });
  assert.equal(kept.valid, true); assert.equal(kept.items[0].draft.sections[1].text, draft.sections[1].text);
  const matching = previewTemplateUpdates({ ...project, prompts: [{ ...project.prompts[0], draft: fixed.items[0].draft }] }, input);
  assert.equal(matching.items.length, 0); assert.equal(matching.skipped.length, 1);
  assert.deepEqual(project, original);
});

test('rollback surfaces experimental text even when its field never changed between template versions', () => {
  const { base, target } = versions();
  base.draft.sections.push({ id: id(), title: 'TIMELINE', text: 'Original timing' });
  target.draft.sections.push(structuredClone(base.draft.sections[1]));
  const local = instantiateTemplate(target, 'Italian boy', { note: 'C4' });
  local.sections[1].text = 'Independent experimental timing';
  const rollback = mergeTemplateDraft(local, target, base, {}, { reconcile: true });
  assert.equal(rollback.conflicts.length, 1);
  assert.equal(rollback.conflicts[0].current, 'Independent experimental timing');
  assert.equal(rollback.conflicts[0].incoming, 'Original timing');
  const restored = mergeTemplateDraft(local, target, base, { [rollback.conflicts[0].key]: 'template' }, { reconcile: true });
  assert.equal(restored.draft.sections[1].text, 'Original timing');
  // Forward revisions still preserve unrelated instance edits without forcing replacement.
  assert.equal(mergeTemplateDraft(local, base, target).draft.sections[1].text, local.sections[1].text);
});

test('template apply and rollback preserve the entire prompt variable configuration', () => {
  const { base, target } = versions();
  const local = instantiateTemplate(base, 'Singer', {note:'D4'});
  local.variables = [{name:'note',type:'list',required:true,options:['D4','E4'],value:'D4',defaultValue:'E4'}, {name:'unused',type:'number',required:false,min:1,max:5,step:1,value:'3',defaultValue:'2'}];
  target.draft.variables = [{name:'note',type:'text',required:false,value:'Wrong singer',defaultValue:'Wrong default'}];
  const updated = mergeTemplateDraft(local, base, target);
  assert.deepEqual(updated.draft.variables, local.variables);
  assert.equal(updated.conflicts.some(c=>c.key.startsWith('variable:')), false);
  assert.deepEqual(mergeTemplateDraft(updated.draft, target, base, {}, {reconcile:true}).draft.variables, local.variables);
  target.draft.sections[0].text += ' {new-variable}';
  const missing = mergeTemplateDraft(local, base, target);
  assert.deepEqual(missing.draft.variables, local.variables);
  assert.match(missing.expandedPrompt, /\{new-variable\}/);
});
