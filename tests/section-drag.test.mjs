import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { reorderPromptSections, isReferenceRoleSection } from '../public/prompt-state.mjs';

// Exercise the actual event handlers with a small DOM, including the state before pointerup.
const source = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
const setup = source.slice(source.indexOf('function setupSectionDrag() {'), source.indexOf('const foldedSections'));
function fixture(group = false) {
  const handlers = {}, classes = new Map();
  const sections = group ? [{ id: 'a', title: 'REFERENCE ROLES' }, { id: 'b', title: 'CAMERA' }, { id: 'c', title: 'REFERENCE ROLES' }] : ['a', 'b', 'c'].map(id => ({ id, title: id }));
  const project = { id: 'project', draft: { sections } };
  const container = {
    children: [], addEventListener: (name, handler) => { handlers[name] = handler; },
    insertBefore(row, target) {
      this.children = this.children.filter(s => s !== row);
      this.children.splice(target ? this.children.indexOf(target) : this.children.length, 0, row);
    }
  };
  const rows = (group ? ['group', 'b'] : ['a', 'b', 'c']).map(id => {
    classes.set(id, new Set());
    return { id, dataset: { sectionId: id }, parentNode: container, isConnected: true,
      hasAttribute: name => id === 'group' && name === 'data-reference-group',
      closest: selector => selector.startsWith('input,') ? null : rows.find(s => s.id === id),
      getBoundingClientRect: () => ({ top: container.children.indexOf(rows.find(s => s.id === id)) * 100, height: 100 }),
      get nextSibling() { return container.children[container.children.indexOf(this) + 1] || null; },
      classList: { add: name => classes.get(id).add(name), remove: name => classes.get(id).delete(name), contains: name => classes.get(id).has(name) }
    };
  });
  container.children = [...rows];
  let hit = rows[1], saved = 0;
  const context = { project, activeDraft: { id: 'draft' }, reorderPromptSections, isReferenceRoleSection,
    $: () => container, renderSections: () => { container.children = group ? [...rows] : project.draft.sections.map(s => rows.find(row => row.id === s.id)); },
    updateDraft: () => saved++, scheduleOwnedSection: () => {},
    document: { addEventListener: (name, handler) => { handlers[name] = handler; }, elementFromPoint: () => hit,
      querySelectorAll: () => rows.filter(row => row.classList.contains('section-dragging')) }
  };
  vm.runInNewContext(`let sectionDrag = null; ${setup}; setupSectionDrag();`, context);
  const event = (target, y) => ({ target, button: 0, clientX: 10, clientY: y, preventDefault() {} });
  return { rows, project, container, handlers, classes, context, event, saved: () => saved, hit: row => { hit = row; } };
}

test('section moves in normal flow before release, then persists on release', () => {
  const f = fixture();
  f.handlers.pointerdown(f.event(f.rows[0], 20));
  f.handlers.pointermove(f.event(f.rows[1], 175));
  assert.deepEqual(f.container.children.map(s => s.id), ['b', 'a', 'c']);
  assert.deepEqual(Array.from(f.project.draft.sections, s => s.id), ['a', 'b', 'c']);
  assert.equal(f.rows[0].classList.contains('section-dragging'), true);
  f.handlers.pointerup();
  assert.deepEqual(Array.from(f.project.draft.sections, s => s.id), ['b', 'a', 'c']);
  assert.equal(f.saved(), 1);
  assert.equal(f.rows[0].classList.contains('section-dragging'), false);
});

test('cancel restores preview order without saving; editing controls never start a drag', () => {
  const f = fixture();
  f.handlers.pointerdown(f.event(f.rows[0], 20));
  f.handlers.pointermove(f.event(f.rows[1], 175));
  f.handlers.pointercancel();
  assert.deepEqual(f.container.children.map(s => s.id), ['a', 'b', 'c']);
  assert.equal(f.saved(), 0);
  f.handlers.pointerdown(f.event({ closest: () => ({}) }, 20));
  f.handlers.pointermove(f.event(f.rows[1], 175));
  assert.deepEqual(f.container.children.map(s => s.id), ['a', 'b', 'c']);
});

test('Reference Roles previews as one row and persists all snippets together', () => {
  const f = fixture(true);
  f.handlers.pointerdown(f.event(f.rows[0], 20));
  f.handlers.pointermove(f.event(f.rows[1], 175));
  assert.deepEqual(f.container.children.map(s => s.id), ['b', 'group']);
  f.handlers.pointerup();
  assert.deepEqual(Array.from(f.project.draft.sections, s => s.id), ['b', 'a', 'c']);
});
