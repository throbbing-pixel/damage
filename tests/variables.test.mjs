import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from '../server.mjs';
import { defaultDraft, createPayload } from '../lib/domain.mjs';
import { ElementLibrary } from '../lib/element-library.mjs';
import { variableNames, validateVariables, expandVariables, instantiateTemplate, resolvedPrompt } from '../public/variables.mjs';
import { fingerprint, ownedElementPatch, attachLibraryElement } from '../public/prompt-state.mjs';
const note = { name: 'note', type: 'list', required: true, options: ['C4 (261.63 Hz)', 'E4 (329.63 Hz)'], defaultValue: '', value: 'C4 (261.63 Hz)' };
const draft = () => ({ ...defaultDraft(), title: 'Singer', referenceMode: 'asset-aliases', assetAliases: [], sections: [{ id: 'voice-section', title: 'SING {note}', text: 'Sing /ɑː/ on {note}. Repeat {note}.' }], variables: [structuredClone(note)] });
test('variables detect complete tokens and expand literally without modifying linked source sections', async () => {
  const d = draft(), before = structuredClone(d);
  assert.deepEqual(variableNames({ prompt: 'Use {note}, {note}, {speed}, {{json}}, {incomplete', sections: d.sections }), ['note', 'speed']);
  const expanded = expandVariables(d);
  assert.match(expanded.sections[0].text, /C4 \(261.63 Hz\)/);
  assert.deepEqual(d, before);
  const payload = await createPayload(d, [], () => assert.fail());
  assert.equal(payload.content[0].text, resolvedPrompt(d));
  assert.doesNotMatch(payload.content[0].text, /\{note\}/);
  assert.notEqual(fingerprint(d), fingerprint({ ...d, variables: [{ ...note, value: 'E4 (329.63 Hz)' }] }));
  assert.equal(expandVariables({ prompt: '{value}', variables: [{ name: 'value', type: 'text', required: true, value: '$& $1', defaultValue: '' }] }).prompt, '$& $1');
  d.sections[0].elementBindingId = 'voice-binding'; d.sections[0].elementSectionId = 'source-section';
  const patch = ownedElementPatch(d, { id: 'voice', bindingId: 'voice-binding' }, { referenceId: 'voice', sections: [], versionId: 'version', configId: 'config' });
  assert.match(patch.sections[0].text, /\{note\}/); assert.equal(patch.variables, undefined);
});
test('unknown, missing and out-of-domain variables block generation; defaults and numeric steps work', async () => {
  assert.throws(() => expandVariables({ ...draft(), variables: [] }), /Create the variable/);
  assert.throws(() => expandVariables({ ...draft(), variables: [{ ...note, value: '' }] }), /Choose a value/);
  assert.throws(() => validateVariables([{ ...note, value: 'G4' }]), /listed value/);
  assert.throws(() => validateVariables([note, note]), /unique/);
  assert.throws(() => validateVariables([{ ...note, options: [] }]), /choices/);
  const range = { name: 'speed', type: 'number', required: true, min: 0, max: 1, step: 0.1, value: '0.3', defaultValue: '' };
  assert.equal(expandVariables({ prompt: '{speed}', variables: [range] }).prompt, '0.3');
  for (const value of ['0.35', '2', 'oops']) assert.throws(() => validateVariables([{ ...range, value }]), /steps/);
  assert.equal(expandVariables({ ...draft(), variables: [{ ...note, value: '', defaultValue: note.value }] }).sections[0].text, expandVariables(draft()).sections[0].text);
  assert.equal(expandVariables({ prompt: 'A{optional}B', variables: [{ name: 'optional', type: 'text', required: false, value: '', defaultValue: '' }] }).prompt, 'AB');
});
test('template instances prompt for required values and receive independent section and binding identities', () => {
  const d = draft(); d.sections[0].elementBindingId = 'old-binding';
  d.assetAliases = [{ id: 'voice', assetId: '', bindingId: 'old-binding', referenceSectionId: 'voice-section' }];
  const version = { id: crypto.randomUUID(), templateId: crypto.randomUUID(), version: 2, name: 'Singer', draft: d };
  assert.throws(() => instantiateTemplate(version, 'E singer'), /Choose a value/);
  const copy = instantiateTemplate(version, 'E singer', { note: 'E4 (329.63 Hz)' });
  assert.notEqual(copy.sections[0].id, d.sections[0].id);
  assert.equal(copy.sections[0].elementBindingId, copy.assetAliases[0].bindingId);
  assert.equal(copy.assetAliases[0].referenceSectionId, copy.sections[0].id);
  assert.equal(copy.templateSource.versionId, version.id);
  assert.equal(version.draft.variables[0].value, note.value);
});
test('project templates retain immutable versions, instantiate named prompts and snapshot expanded generations', async t => {
  const root = await mkdtemp('/tmp/damage-variables-test-'); t.after(() => rm(root, { recursive: true, force: true }));
  const sent = [];
  const server = createServer({ dataDir: root, envFile: root + '/.env', apiKey: 'mock', higgsfieldKey: 'mock', fetchImpl: async (url, options) => { sent.push(JSON.parse(options.body)); return Response.json(url.includes('higgsfield') ? { request_id: 'hf-job' } : { id: 'mock-job' }); } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const request = async (url, method = 'GET', body) => { const response = await fetch(origin + url, { method, headers: { Origin: origin, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }); return { status: response.status, data: await response.json() }; };
  const p = (await request('/api/projects', 'POST', { name: 'Choir' })).data, base = `/api/projects/${p.id}`;
  for (const file of ['/variables.mjs', '/variable-ui.mjs']) {
    const response = await fetch(origin + file); assert.equal(response.status, 200); assert.match(response.headers.get('content-type'), /javascript/);
  }
  const first = (await request(base + '/templates', 'POST', { name: 'Singer template', draft: draft() })).data;
  const changed = draft(); changed.sections[0].text = 'New instruction {note}';
  const second = (await request(base + '/templates', 'POST', { name: 'Singer template', draft: changed })).data;
  assert.equal(first.draft.variables, undefined); assert.equal(second.draft.variables, undefined);
  assert.equal(second.templateId, first.templateId); assert.equal(second.version, 2);
  assert.equal((await request(base + '/templates')).data[1].draft.sections[0].text, first.draft.sections[0].text);
  assert.equal((await request(base + '/prompts', 'POST', { name: 'Missing', templateVersionId: first.id, values: {} })).status, 400);
  const prompt = (await request(base + '/prompts', 'POST', { name: 'E singer', templateVersionId: first.id, values: { note: 'E4 (329.63 Hz)' } })).data;
  assert.equal(prompt.draft.promptId, prompt.id); assert.equal(prompt.draft.templateSource.version, 1);
  const job = (await request(base + '/jobs', 'POST', prompt.draft)).data;
  assert.equal(job.draft.variables[0].value, 'E4 (329.63 Hz)');
  assert.equal(job.draft.sections[0].text, first.draft.sections[0].text);
  assert.match(job.draft.resolvedPrompt, /E4 \(329.63 Hz\)/); assert.equal(job.draft.submittedPrompt, sent[0].content[0].text);
  const unresolved = { ...prompt.draft, variables: [] };
  assert.equal((await request(base + '/jobs', 'POST', unresolved)).status, 400); assert.equal(sent.length, 1);
  const hf = { ...prompt.draft, provider: 'higgsfield', model: 'bytedance/seedance-2.5' };
  const batch = await request(base + '/job-batches', 'POST', { draft: hf, count: 2 });
  assert.equal(batch.status, 201); assert.equal(batch.data.jobs.length, 2);
  for (const take of batch.data.jobs) { assert.equal(take.draft.submittedPrompt, job.draft.resolvedPrompt); assert.equal(take.draft.templateSource.versionId, first.id); }
  const other = (await request('/api/projects', 'POST', { name: 'Other' })).data;
  assert.deepEqual((await request(`/api/projects/${other.id}/templates`)).data, []);
  assert.equal((await request(`/api/projects/${other.id}/prompts`, 'POST', { name: 'Cross project', templateVersionId: first.id, values: {} })).status, 404);
  const library = new ElementLibrary(root);
  const element = await library.save({ projectId: p.id, name: 'Voice', referenceId: 'voice', snippet: '@voice sings {note}.', sections: [] }, null, { name: 'voice.png', mime: 'image/png', bytes: Buffer.from('image') });
  const linked = attachLibraryElement(draft(), element);
  const saved = await request(base + '/templates', 'POST', { name: 'Linked singer', draft: linked });
  assert.equal(saved.status, 201); assert.equal(saved.data.draft.elementSnapshots[0].dirty, false);
  await library.save({ snippet: '@voice sings something different.' }, element.id);
  assert.equal((await library.get(element.id, element.versionId)).snippet, '@voice sings {note}.');
  assert.equal((await request(base + '/templates')).data[0].draft.sections.find(s => s.elementSectionKind === 'reference').text, '@voice sings {note}.');
});

test('legacy template variables cannot supply defaults or restrict new prompt variables', () => {
  const version = { id: crypto.randomUUID(), templateId: crypto.randomUUID(), version: 1, name: 'Legacy', draft: draft() };
  version.draft.variables[0].defaultValue = 'C4 (261.63 Hz)';
  assert.throws(() => instantiateTemplate(version, 'New singer'), /Choose a value/);
  const copy = instantiateTemplate(version, 'New singer', { note: 'B3' });
  assert.deepEqual(copy.variables, [{name:'note',type:'text',required:true,value:'B3',defaultValue:''}]);
  assert.ok(version.draft.variables[0].options.length);
});

test('composer variable tooltips use prompt values, then defaults, and identify missing values', async () => {
  const {variableTooltip}=await import('../public/variables.mjs');
  const d={variables:[{name:'note',value:'D4',defaultValue:'C4'},{name:'voice',value:'',defaultValue:'Warm voice'},{name:'empty',value:'',defaultValue:''}]};
  assert.equal(variableTooltip(d,'note'),'{note}: D4');
  assert.equal(variableTooltip(d,'voice'),'{voice}: Warm voice');
  assert.equal(variableTooltip(d,'empty'),'{empty}: No value set.');
  assert.equal(variableTooltip(d,'unknown'),'{unknown}: Not defined in this prompt.');
  d.variables[0].value='E4';assert.equal(variableTooltip(d,'note'),'{note}: E4');
});
