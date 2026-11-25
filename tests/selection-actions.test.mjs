import test from 'node:test';
import assert from 'node:assert/strict';
import { replaceSelectedText, selectedSection, elementFromSelection } from '../public/selection-actions.mjs';
import { attachLibraryElement, ownedElementPatch } from '../public/prompt-state.mjs';
import { resolvedPrompt } from '../public/variables.mjs';
const draft = text => ({ prompt: '', variables: [], sections: [{ id: 'source', title: 'Performance', text }], assetAliases: [] });
const selection = (d, text) => { const s = d.sections[0], start = s.text.indexOf(text); return { sectionId: s.id, original: s.text, start, end: start + text.length, text }; };
const element = { id: 'new-element', referenceId: 'voice', name: 'Voice', snippet: '', sections: [{ id: 'content', title: 'Performance', text: 'Sing ah.' }], versionId: 'v1', configId: 'config', version: 1 };

test('selection variable replaces exactly the selected occurrence and preserves compiled text', () => {
  const d = draft('Sing C4, then C4.');
  const next = replaceSelectedText(d, selection(d, 'C4'), '{note}');
  next.variables = [{ name: 'note', type: 'text', required: true, value: 'C4', defaultValue: 'C4' }];
  assert.equal(next.sections[0].text, 'Sing {note}, then C4.');
  assert.equal(resolvedPrompt(next), resolvedPrompt(d));
  assert.equal(d.sections[0].text, 'Sing C4, then C4.');
  assert.throws(() => selectedSection(next, selection(d, 'C4')), /changed/);
});

test('extracting middle text preserves order and creates one linked reference without duplicating content', () => {
  const d = draft('Before. Sing ah. After.');
  const next = elementFromSelection(d, selection(d, 'Sing ah.'), element);
  assert.deepEqual(next.sections.map(s => s.text), ['Before. ', 'Sing ah.', ' After.']);
  assert.equal(next.sections[1].elementSectionId, 'content');
  assert.equal(next.sections[1].elementBindingId, next.assetAliases[0].bindingId);
  assert.equal(next.assetAliases[0].elementId, element.id);
  assert.equal(new Set(next.sections.map(s => s.id)).size, 3);
  assert.equal(d.sections.length, 1);
});

test('full-section extraction replaces the section and supports a full notebook', () => {
  const d = draft('Sing ah.');
  d.sections.push(...Array.from({ length: 19 }, (_, i) => ({ id: 'other' + i, title: '', text: 'Other' })));
  const next = elementFromSelection(d, selection(d, 'Sing ah.'), element);
  assert.equal(next.sections.length, 20);
  assert.equal(next.sections[0].elementSectionId, 'content');
  assert.equal(next.sections.filter(s => s.text === 'Sing ah.').length, 1);
});

test('reference role extraction remains a linked role; partial overflow fails without mutating the prompt', () => {
  const d = draft('A warm voice.'); d.sections[0].title = 'REFERENCE ROLES';
  const next = elementFromSelection(d, selection(d, 'A warm voice.'), { ...element, snippet: 'A warm voice.', sections: [] });
  assert.equal(next.sections.length, 1);
  assert.equal(next.sections[0].elementSectionKind, 'reference');
  assert.equal(next.sections[0].text, '@voice: A warm voice.');
  d.sections.push(...Array.from({ length: 19 }, (_, i) => ({ id: 'other' + i, title: '', text: 'Other' })));
  assert.throws(() => elementFromSelection(d, selection(d, 'warm'), element), /20-section/);
  assert.equal(d.assetAliases.length, 0);
});

test('extracting existing owned content detaches locally and preserves the source element', () => {
  const original = { ...element, id: 'original', sections: [{ id: 'old', title: 'Voice', text: 'Before. Sing ah. After.' }] };
  const d = attachLibraryElement({ ...draft(''), sections: [] }, original);
  const next = elementFromSelection(d, selection(d, 'Sing ah.'), element);
  const patch = ownedElementPatch(next, next.assetAliases[0], original);
  assert.deepEqual(patch.sections, original.sections);
  assert.equal(next.sections[0].elementLinked, false);
  assert.equal(next.sections.at(-1).elementLinked, false);
  assert.equal(d.sections[0].text, original.sections[0].text);
});

test('partial sentence can become a role with an inline @reference, without breaking the sentence', () => {
  const d = draft('Sing C4 with a warm natural voice.');
  const next = elementFromSelection(d, selection(d, 'warm natural voice'), { ...element, snippet: 'warm natural voice', sections: [] }, { asRole: true });
  assert.deepEqual(next.sections.map(s => s.text), ['@voice: warm natural voice', 'Sing C4 with a @voice.']);
  assert.equal(next.sections[0].elementSectionKind, 'reference');
  assert.equal(next.assetAliases[0].elementId, element.id);
  assert.equal(d.sections[0].text, 'Sing C4 with a warm natural voice.');
});
