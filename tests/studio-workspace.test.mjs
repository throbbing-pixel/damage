import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { elementIdFromFilename } from '../public/prompt-state.mjs';

const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
const functionSource = (name, next) => app.slice(app.indexOf(`function ${name}(`), app.indexOf(`function ${next}(`));

test('hidden Composer never measures highlight mirrors or moves reference scroll', () => {
  const focus = functionSource('updatePromptReferenceFocus', 'hoverPromptReference');
  const highlights = functionSource('renderReferenceHighlights', 'addEmptyElement');
  for (const workspaceMode of ['assets', 'generations', 'composer']) {
    const context = { workspaceMode, $: () => ({ hidden: true }), document: new Proxy({}, { get() { throw new Error('Hidden editor DOM must not be measured'); } }) };
    vm.runInNewContext(focus + highlights + '\nupdatePromptReferenceFocus(); renderReferenceHighlights();', context);
  }
});

test('adding media inserts a complete binding with one render, while replacing keeps the slot', () => {
  const source = functionSource('dropTrayAsset', 'loadHumanTray').replace(/async\s*$/, '');
  const project = { draft: { assetAliases: [{ id: 'portrait', assetId: 'old' }] }, assets: [{ id: 'new', name: 'Portrait.png', mime: 'image/png' }] };
  const bindings = [];
  const context = { project, libraryAssets: [], selectedElement: null, elementIdFromFilename, bindLocalElement: (slot, asset) => { const alias = project.draft.assetAliases.find(a => a.id === slot); assert.ok(alias); alias.assetId = asset; bindings.push([slot, asset]); } };
  vm.runInNewContext(source + "\ndropTrayAsset(null, 'new');", context);
  assert.equal(bindings.length, 1);
  assert.deepEqual(bindings[0], ['portrait-2', 'new']);
  assert.equal(project.draft.assetAliases.length, 2);
  vm.runInNewContext(source + "\ndropTrayAsset('portrait', 'new');", context);
  assert.equal(project.draft.assetAliases.length, 2);
  assert.equal(project.draft.assetAliases[0].assetId, 'new');
  project.draft.assetAliases = Array.from({length:50}, (_,i) => ({id:'slot'+i}));
  assert.throws(() => vm.runInNewContext(source + "\ndropTrayAsset(null, 'new');", context), /50 elements/);
  assert.equal(project.draft.assetAliases.length, 50);
});
