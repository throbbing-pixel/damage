import { elementIdFromFilename, isReferenceRoleSection } from './prompt-state.mjs';
import { selectedSection, replaceSelectedText, elementFromSelection } from './selection-actions.mjs';
const $ = id => document.getElementById(id);
export const selectionActions = () => '<span class="section-selection-actions" hidden><button type="button" data-selection-variable data-hint="Replace selected text with a configurable variable.">Create variable</button><button type="button" data-selection-element data-hint="Move selected text into a reusable element and add it to References.">Create element</button></span>';
export function setupSelectionUI({ context, apply, variableUI, api, refreshElements, flush, toast }) {
  let selection = null, elementSelection = null;
  const owner = () => `${context().project?.id}:${context().record?.id}`;
  function current(snapshot) {
    if (snapshot.owner !== owner()) throw new Error('The active prompt changed. Select the text again.');
    return selectedSection(context().project.draft, snapshot);
  }
  function update() {
    document.querySelectorAll('.section-selection-actions').forEach(el => { el.hidden = true; });
    const active = document.activeElement;
    let input = active;
    if (selection && active?.closest('.section-header-actions, .section-selection-actions')) {
      const row = [...document.querySelectorAll('[data-section-id]')].find(el => el.dataset.sectionId === selection.sectionId);
      if (row && (row.contains(active) || row.closest('[data-reference-group]')?.contains(active))) input = row.querySelector('[data-section-text]');
    }
    if (!input?.matches('#prompt-sections [data-section-text]') || input.selectionStart === input.selectionEnd) { selection = null; return; }
    const start = input.selectionStart, end = input.selectionEnd, text = input.value.slice(start, end);
    if (!text.trim()) { selection = null; return; }
    const row = input.closest('[data-section-id]');
    selection = { owner: owner(), sectionId: row.dataset.sectionId, original: input.value, start, end, text };
    const actions = (row.closest('[data-reference-group]') || row).querySelector('.section-selection-actions');
    if (actions) actions.hidden = false;
  }
  document.addEventListener('selectionchange', update);
  document.addEventListener('focusin', update);
  document.addEventListener('focusout', () => requestAnimationFrame(update));
  // Keep the selection intact until the header action captures it, including on touch/pen.
  document.addEventListener('pointerdown', e => { if (e.target.closest('.section-selection-actions')) e.preventDefault(); }, true);
  document.addEventListener('click', e => {
    const button = e.target.closest('[data-selection-variable], [data-selection-element]');
    if (!button) return;
    e.stopPropagation();
    try {
      if (!selection) throw new Error('Select some prompt text first.');
      const snapshot = { ...selection }, section = current(snapshot);
      if (button.hasAttribute('data-selection-variable')) {
        if (snapshot.text.length > 2000) throw new Error('Select up to 2,000 characters for a variable.');
        variableUI.createFromSelection(snapshot.text, name => {
          const source = current(snapshot);
          apply(replaceSelectedText(context().project.draft, snapshot, `{${name}}`), source.id);
        });
      } else {
        if (isReferenceRoleSection(section) && snapshot.text.length > 5000) throw new Error('Reference snippets support up to 5,000 characters.');
        elementSelection = snapshot;
        $('selection-element-name').value = section.title && !isReferenceRoleSection(section) ? section.title : 'New element';
        $('selection-element-id').value = elementIdFromFilename($('selection-element-name').value, [...context().project.draft.assetAliases, ...context().elements.map(el => ({ id: el.referenceId }))]);
        $('selection-element-preview').textContent = snapshot.text;
        $('selection-element-kind').value = isReferenceRoleSection(section) || snapshot.text.trim() !== section.text.trim() ? 'role' : 'section';
        $('selection-element-kind').disabled = isReferenceRoleSection(section);
        $('selection-element-message').textContent = `Create reusable content and add it to References. A reference role replaces selected text with @id; a prompt section moves it into its own linked section. You can attach an asset in the element editor.${section.elementBindingId ? ' This section will be unlinked from its previous element in this prompt.' : ''}`;
        $('selection-element-error').textContent = '';
        $('selection-element-dialog').showModal();
      }
    } catch (error) { toast(error.message, true); }
  }, true);
  $('selection-element-form').onsubmit = async e => {
    e.preventDefault(); const button = e.submitter; button.disabled = true;
    try {
      const snapshot = elementSelection;
      current(snapshot);
      await flush();
      const source = current(snapshot), asRole = $('selection-element-kind').value === 'role', reference = isReferenceRoleSection(source) || asRole;
      if (reference && snapshot.text.length > 5000) throw new Error('Reference snippets support up to 5,000 characters. Choose Prompt section for longer text.');
      const payload = { projectId: context().project.id, name: $('selection-element-name').value.trim(), referenceId: $('selection-element-id').value.trim(), snippet: reference ? snapshot.text : '', sections: reference ? [] : [{ id: crypto.randomUUID(), title: source.title, text: snapshot.text }] };
      // Validate capacity and selection before creating a persistent library entry.
      elementFromSelection(context().project.draft, snapshot, { ...payload, id: crypto.randomUUID(), versionId: crypto.randomUUID(), configId: crypto.randomUUID(), version: 1 }, { asRole });
      const created = await api('/api/element-library', 'POST', payload);
      if (!$('selection-element-dialog').open) throw new Error('Element saved to the library. Reopen it to add it to the prompt.');
      current(snapshot);
      const next = elementFromSelection(context().project.draft, snapshot, created, { asRole });
      apply(next);
      $('selection-element-dialog').close();
      await refreshElements();
      toast(`${created.name} created and added to References.`);
    } catch (error) { $('selection-element-error').textContent = error.message; }
    finally { button.disabled = false; }
  };
}
