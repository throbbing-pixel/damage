import { composeNotebookSections } from './prompt-state.mjs';
import { captureTemplateSource, savedInputsDiffer, savedTemplateDiffers, templateContentChanges, templateTextDiff, highlightTextDiff } from './prompt-drafts.mjs';
import { createTemplateUpdateUI } from './template-update-ui.mjs';
import { variableNames, validateVariables, instantiateTemplate, resolvedPrompt } from './variables.mjs';
const $ = id => document.getElementById(id);
const escape = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export function createVariableUI({ context, changed, persist, api, createPrompt, editTemplate, templateSaved, updatedPrompts, restoreDraft, openLatestSaved, openPreviousLocal, toast }) {
  const updates = createTemplateUpdateUI({ context, persist, api, updatedPrompts, restoreDraft, toast });
  let saveTarget = null, saveOwner = null, saveSource = null;
  let timer, owner = '', ignored = new Set(), editing = null, templates = [], templateOwner;
  const key = () => { const c = context(); return `${c.project?.id}:${c.record?.id}`; };
  const draft = () => context().project?.draft;
  const modalOpen = () => Boolean(document.querySelector('dialog[open]'));
  function render() {
    const d = draft();
    $('open-variables').disabled = $('open-templates').disabled = !d;
    $('variable-count').textContent = d?.variables?.length || 0;
    const templateEdit = context().record?.templateEdit;
    $('open-variables').disabled = Boolean(templateEdit) || !d;
    $('template-edit-banner').hidden = !templateEdit;
    $('prompt-composer').classList.toggle('editing-template', Boolean(templateEdit));
    $('template-edit-name').textContent = templateEdit ? `Editing Template: ${templateEdit.name} · v${templateEdit.version}` : '';
    $('template-edit-status').textContent = context().record?.dirty ? 'Changes kept locally. Save a new version to publish them.' : 'Editing a local copy. Save a new version when ready.';
    const source = d?.templateSource;
    $('template-origin').hidden = !source;
    $('template-origin').textContent = source ? `Template: ${source.name} · v${source.version}` : '';
    $('template-origin').title = $('template-origin').textContent;
    const { project, record } = context(), prompt = project?.prompts?.find(p => p.id === record?.promptId);
    const newer = savedTemplateDiffers(prompt, d) || savedInputsDiffer(prompt,d,record?.baseline), previous = record?.savedDraftBackups?.at(-1);
    $('saved-prompt-status').hidden = !newer && !previous;
    $('prompt-template-row').hidden = !source && !newer && !previous;
    $('saved-prompt-message').textContent = newer ? 'The saved prompt has updated content or inputs. Your local draft has been preserved.' : previous ? 'Latest saved prompt loaded. Your previous local draft is preserved.' : '';
    $('saved-prompt-message').title = $('saved-prompt-message').textContent;
    $('open-latest-saved-prompt').hidden = !newer;
    $('open-latest-saved-prompt').textContent = newer && prompt.draft.templateSource ? `Open latest saved · v${prompt.draft.templateSource.version}` : 'Open latest saved';
    $('open-previous-local-draft').hidden = newer || !previous;
    clearTimeout(timer); timer = setTimeout(detect, 650);
  }
  function detect() {
    if (!draft() || context().record?.templateEdit) return;
    if (owner !== key()) { owner = key(); ignored = new Set(); }
    const names = variableNames(draft());
    for (const name of ignored) if (!names.includes(name)) ignored.delete(name);
    if (modalOpen()) return;
    const name = names.find(n => !draft().variables?.some(v => v.name === n) && !ignored.has(n));
    if (name) edit(name, true);
  }
  function control(v, index, template = false) {
    const value = template ? v.defaultValue : v.value;
    const attr = `data-${template ? 'template' : 'variable'}-value="${index}" aria-label="Value for ${escape(v.name)}"`;
    if (v.type === 'list') return `<select ${attr}><option value="">Choose…</option>${v.options.map(option => `<option ${option === value ? 'selected' : ''}>${escape(option)}</option>`).join('')}</select>`;
    return `<input ${attr} ${v.type === 'number' ? `type="number" min="${v.min}" max="${v.max}" step="${v.step}"` : 'maxlength="2000"'} value="${escape(value)}" placeholder="${escape(v.defaultValue || (v.required ? 'Required' : 'Optional'))}">`;
  }
  function renderList() {
    const variables = draft()?.variables || [];
    $('variable-list').innerHTML = variables.map((v, i) => `<div class="variable-row"><label><span>{${escape(v.name)}} <small>${v.required ? 'Required' : 'Optional'} · ${v.type === 'list' ? `${v.options.length} choices` : v.type === 'number' ? `${v.min}–${v.max}, step ${v.step}` : 'Text'}</small></span>${control(v, i)}</label><button data-edit-variable="${i}">Edit</button></div>`).join('') || '<p class="hint">No variables yet. Add one, or type {note} into a section.</p>';
    renderPreview();
  }
  function renderPreview() {
    try { $('variable-preview').textContent = resolvedPrompt(draft()); }
    catch (error) { $('variable-preview').textContent = error.message; }
  }
  function edit(name = '', detected = false, selection = null) {
    const existing = draft().variables?.find(v => v.name === name);
    editing = { original: existing?.name, name, owner: key(), selection };
    $('variable-definition-heading').textContent = existing ? `Edit {${name}}` : 'Create variable';
    $('variable-detected-message').textContent = detected ? `Found {${name}} in this prompt. Define its value and available choices.` : 'Lists use one complete value per line, such as C4 (261.63 Hz).';
    $('variable-name').value = name; $('variable-name').readOnly = Boolean(existing || detected);
    $('variable-type').value = existing?.type || 'text';
    $('variable-options').value = existing?.options?.join('\n') || '';
    for (const part of ['min', 'max', 'step']) $('variable-' + part).value = existing?.[part] ?? ({ min: 0, max: 100, step: 1 }[part]);
    $('variable-value').value = existing?.value || selection?.value || ''; $('variable-default').value = existing?.defaultValue || selection?.value || '';
    if (selection) $('variable-detected-message').textContent = 'Name this variable. The selected text is its current and default value; applying replaces the selection with {name}.';
    $('variable-required').checked = existing?.required ?? true;
    $('variable-definition-error').textContent = ''; typeChanged(); $('variable-definition-dialog').showModal();
  }
  function typeChanged() {
    $('variable-options-row').hidden = $('variable-type').value !== 'list';
    $('variable-range-row').hidden = $('variable-type').value !== 'number';
    $('variable-options').required = $('variable-type').value === 'list';
    for (const p of ['min', 'max', 'step']) $('variable-' + p).required = $('variable-type').value === 'number';
  }
  function templateChoices(preferred) {
    const visible = templates.filter(v => !v.deletedAt || $('template-show-deleted').checked);
    $('template-choice').innerHTML = visible.map(v => `<option value="${v.id}">${escape(v.name)} · v${v.version}${v.deletedAt ? ' (deleted)' : ''}</option>`).join('');
    if (visible.some(v => v.id === preferred)) $('template-choice').value = preferred;
    $('template-empty').hidden = Boolean(visible.length); $('template-create-form').hidden = !visible.length;
    templateChanged();
  }
  async function openTemplates(preferredVersionId) {
    const id = context().project.id;
    await persist(); templates = await api(`/api/projects/${id}/templates?includeDeleted=true`);
    if (id !== context().project?.id) return;
    templateOwner = id;
    const preferred = preferredVersionId || draft()?.templateSource?.versionId;
    $('template-show-deleted').checked = Boolean(templates.find(v => v.id === preferred)?.deletedAt);
    templateChoices(preferred); $('template-dialog').showModal();
  }
  function templateChanged() {
    const version = templates.find(v => v.id === $('template-choice').value);
    const deleted = !version || Boolean(version.deletedAt);
    for (const id of ['template-apply-active', 'template-update-prompts', 'template-edit', 'template-create']) $(id).disabled = deleted;
    $('template-delete-version').disabled = deleted; $('template-restore-version').hidden = !version?.deletedAt;
    const source = draft()?.templateSource;
    $('template-current-source').textContent = source ? `Current prompt uses ${source.name} · v${source.version}. Choosing another version here does not change the prompt until you apply it.` : 'This prompt is not linked to a template yet.';
    $('template-switch-current').textContent = source?.versionId === version?.id ? 'Reapply version to current prompt…' : source && source.templateId !== version?.templateId ? 'Switch current prompt to this template…' : 'Use version for current prompt…';
    $('template-switch-current').disabled = deleted || !context().record?.promptId || !version || !source?.versionId;
    $('template-revision-notes').hidden = !version?.changeNotes;
    $('template-revision-notes-text').textContent = version?.changeNotes || '';
    $('template-create-error').textContent = '';
    $('template-prompt-name').value = version ? version.name + ' — variation' : '';
    $('template-values').innerHTML = (version ? variableNames(version.draft).map(name => ({ name, type: 'text', required: true, defaultValue: '' })) : []).map((v, i) => `<label>{${escape(v.name)}}${v.required ? ' · Required' : ''}${control(v, i, true)}</label>`).join('');
  }
  function nextVersionChanged() {
    const enabled = $('template-next-version').checked && saveTarget;
    $('template-save-name').disabled = Boolean(enabled);
    $('template-save-name').value = enabled ? `${saveTarget.name} · v${saveTarget.version + 1}` : saveTarget?.name || saveSource?.draft.title || '';
    $('template-version-hint').textContent = enabled ? 'Adds a version to this template; older versions remain available.' : 'Enter a new template name to create a separate template.';
  }
  async function openSave() {
    const openingKey = key();
    await persist();
    if (key() !== openingKey) throw new Error('The selected prompt changed. Reopen Save as template.');
    saveSource = captureTemplateSource(context().project, context().record);
    saveOwner = saveSource.projectId;
    templates = await api(`/api/projects/${saveOwner}/templates?includeDeleted=true`);
    if (key() !== openingKey) throw new Error('The selected prompt changed. Reopen Save as template.');
    const family = saveSource.draft.templateSource?.templateId;
    saveTarget = templates.filter(v => family ? v.templateId === family : v.name === saveSource.draft.title).sort((a,b) => b.version - a.version)[0] || null;
    $('template-next-version').disabled = !saveTarget;
    $('template-next-version').checked = Boolean(saveTarget);
    nextVersionChanged();
    $('template-save-source').textContent = `Source prompt: ${saveSource.draft.title || 'Untitled prompt'} · current local draft`;
    const sourceVersion = templates.find(v => v.id === saveSource.draft.templateSource?.versionId);
    const differences = sourceVersion ? templateContentChanges(saveSource.draft, sourceVersion) : [];
    $('template-save-differences').hidden = !sourceVersion;
    $('template-save-differences').textContent = sourceVersion ? differences.length ? `Includes current text changes from v${sourceVersion.version}: ${differences.join(', ')}. Review the snapshot below before saving.` : `Prompt text matches v${sourceVersion.version}. Reference bindings will also be saved. Variables remain with each prompt.` : '';

    const diffPanel = $('template-save-changes');
    diffPanel.replaceChildren();
    const heading = document.createElement('h3');
    heading.textContent = sourceVersion ? `Prompt changes since v${sourceVersion.version} (this prompt’s source)` : 'New template content';
    diffPanel.append(heading);
    const changes = templateTextDiff(saveSource.draft, sourceVersion);
    if (!changes.length) {
      const message = document.createElement('p'); message.className = 'hint'; message.textContent = 'No prompt text changes.'; diffPanel.append(message);
    }
    for (const change of changes) {
      const item = document.createElement('section'); item.className = 'template-text-change';
      const title = document.createElement('h4'); title.textContent = `${change.status || 'Changed'} · ${change.title}`; item.append(title);
      const sides = document.createElement('div'); sides.className = 'template-diff-sides';
      const highlighted = highlightTextDiff(change.before, change.after);
      for (const [label, text, oldTitle, segments] of [['Before', change.before, change.beforeTitle, highlighted.before], ['Saving', change.after, null, highlighted.after]]) {
        const side = document.createElement('div');
        const caption = document.createElement('strong'); caption.textContent = label + (oldTitle && oldTitle !== change.title ? ` · ${oldTitle}` : '');
        const body = document.createElement('pre');
        body.className = label === 'Before' ? 'template-diff-before' : 'template-diff-after';
        if (!text) body.textContent = '(empty)';
        for (const segment of segments) {
          const span = document.createElement(segment.changed ? 'mark' : 'span');
          span.textContent = segment.text; body.append(span);
        }
        side.append(caption, body); sides.append(side);
      }
      item.append(sides); diffPanel.append(item);
    }
    $('template-save-preview').textContent = [saveSource.draft.prompt, ...composeNotebookSections(saveSource.draft.sections || [])].filter(Boolean).join('\n\n');
    $('template-save-assets').textContent = (saveSource.draft.assetAliases || []).map(a => `@${a.id} — ${a.elementTitle || a.name || a.assetId || 'No asset'}`).join('\n') || 'No reference assets.';
    $('template-change-notes').value = '';
    $('template-save-error').textContent = ''; $('save-template-dialog').showModal();
  }
  function setup() {
    updates.setup();
    $('open-latest-saved-prompt').onclick = () => openLatestSaved().catch(e => toast(e.message, true));
    $('open-previous-local-draft').onclick = () => openPreviousLocal().catch(e => toast(e.message, true));
    $('template-edit-save').onclick = () => openSave().catch(error => toast(error.message, true));
    $('template-edit').onclick = async () => {
      try {
        if (templateOwner !== context().project?.id) throw new Error('Open templates again for the active project.');
        await persist();
        const version = templates.find(v => v.id === $('template-choice').value);
        $('template-dialog').close(); if ($('variables-dialog').open) $('variables-dialog').close();
        editTemplate(version); toast('Template editing draft opened. Changes stay local until you save a new version.');
      } catch (e) { toast(e.message, true); }
    };

    $('template-show-deleted').onchange = () => templateChoices($('template-choice').value);
    $('template-apply-active').onclick = () => updates.open(templates.find(v => v.id === $('template-choice').value), { activeOnly: true, allowRollback: true }).catch(e => toast(e.message, true));
    $('template-delete-version').onclick = async () => {
      const version = templates.find(v => v.id === $('template-choice').value), id = templateOwner;
      if (!version || version.deletedAt) return;
      $('template-delete-description').textContent = `Delete ${version.name} v${version.version}? Existing prompts, drafts and generations will be kept. You can restore the version using Show deleted versions.`;
      const dialog = $('template-delete-dialog'); dialog.returnValue = 'cancel';
      const result = new Promise(resolve => dialog.addEventListener('close', () => resolve(dialog.returnValue), { once: true }));
      dialog.showModal();
      if (await result !== 'delete' || id !== context().project?.id) return;
      try { Object.assign(version, await api(`/api/projects/${id}/templates/${version.id}`, 'DELETE')); templateChoices(); toast('Template version deleted. Existing prompts and generations are unchanged.'); }
      catch(error) { $('template-create-error').textContent = error.message; }
    };
    $('template-restore-version').onclick = async () => {
      const version = templates.find(v => v.id === $('template-choice').value);
      try { Object.assign(version, await api(`/api/projects/${templateOwner}/templates/${version.id}`, 'PATCH', { deleted: false })); templateChoices(version.id); toast('Template version restored.'); }
      catch(error) { $('template-create-error').textContent = error.message; }
    };
    $('template-update-prompts').onclick = () => updates.open(templates.find(v => v.id === $('template-choice').value), { allowRollback: true }).catch(e => toast(e.message, true));
    $('template-switch-current').onclick = () => {
      const version = templates.find(v => v.id === $('template-choice').value);
      updates.open(version, { promptId: context().record?.promptId, allowRollback: true, allowTemplateSwitch: draft()?.templateSource?.templateId !== version?.templateId }).catch(e => toast(e.message, true));
    };
    $('open-variables').onclick = () => { owner = key(); renderList(); $('variables-dialog').showModal(); };
    $('add-variable').onclick = () => edit();
    $('variable-type').onchange = typeChanged;
    $('variable-definition-form').onsubmit = e => {
      e.preventDefault();
      if (editing?.owner !== key()) return $('variable-definition-dialog').close();
      try {
        const name = $('variable-name').value.trim(), type = $('variable-type').value;
        const value = { name, type, required: $('variable-required').checked, value: $('variable-value').value, defaultValue: $('variable-default').value, ...(type === 'list' ? { options: $('variable-options').value.split('\n').map(s => s.trim()).filter(Boolean) } : {}), ...(type === 'number' ? Object.fromEntries(['min', 'max', 'step'].map(p => [p, Number($('variable-' + p).value)])) : {}) };
        const variables = validateVariables([...(draft().variables || []).filter(v => v.name !== editing.original), value]);
        if (!editing.original && draft().variables?.some(v => v.name === name)) throw new Error('That variable already exists. Choose another name.');
        editing.selection?.apply(name);
        draft().variables = variables;
        ignored.delete(name); changed(); renderList(); $('variable-definition-dialog').close();
      } catch (error) { $('variable-definition-error').textContent = error.message; }
    };
    $('variable-definition-dialog').addEventListener('close', () => { if (editing?.owner === key() && !draft().variables?.some(v => v.name === editing.name)) ignored.add(editing.name); editing = null; timer = setTimeout(detect, 100); });
    $('variables-dialog').addEventListener('close', () => { timer = setTimeout(detect, 100); });
    $('variable-list').onclick = e => { const button = e.target.closest('[data-edit-variable]'); if (button) edit(draft().variables[button.dataset.editVariable].name); };
    $('variable-list').onchange = e => {
      if (!e.target.hasAttribute('data-variable-value')) return;
      try { const next = structuredClone(draft().variables); next[Number(e.target.dataset.variableValue)].value = e.target.value; draft().variables = validateVariables(next); changed(); renderPreview(); }
      catch (error) { toast(error.message, true); renderList(); }
    };
    $('open-templates').onclick = () => openTemplates().catch(e => toast(e.message, true));
    $('template-next-version').onchange = nextVersionChanged;
    $('save-template').onclick = $('template-save-current').onclick = () => openSave().catch(error => toast(error.message, true));
    $('template-choice').onchange = templateChanged;
    $('template-values').onchange = () => { $('template-create-error').textContent = ''; };
    $('template-prompt-name').oninput = () => { $('template-create-error').textContent = ''; };
    $('save-template-form').onsubmit = async e => {
      e.preventDefault(); const button = e.submitter; button.disabled = true;
      try {
        const id = context().project.id; if (id !== saveOwner || context().record?.id !== saveSource?.recordId) throw new Error('The selected prompt changed. Reopen Save as template.');
        const sourceDraft = saveSource.draft;
        const version = await api(`/api/projects/${id}/templates`, 'POST', { name: $('template-next-version').checked ? saveTarget.name : $('template-save-name').value, nextVersion: $('template-next-version').checked, ...($('template-next-version').checked ? { templateId: saveTarget.templateId, expectedVersionId: saveTarget.id } : {}), draft: sourceDraft, referenceInputs: [], changeNotes: $('template-change-notes').value });
        templateSaved?.(version);
        $('save-template-dialog').close(); toast(`${version.name} v${version.version} saved.`);
        if ($('template-dialog').open && context().project?.id === id) { $('template-dialog').close(); await openTemplates(version.id); }
      } catch (error) { $('template-save-error').textContent = error.message; }
      finally { button.disabled = false; }
    };
    $('template-create-form').onsubmit = async e => {
      e.preventDefault(); const button = $('template-create'); button.disabled = true;
      try {
        if (templateOwner !== context().project?.id) throw new Error('The active project changed. Open templates again.');
        const version = templates.find(v => v.id === $('template-choice').value);
        const values = Object.fromEntries([...$('template-values').querySelectorAll('[data-template-value]')].map(input => [variableNames(version.draft)[Number(input.dataset.templateValue)], input.value]));
        const name = $('template-prompt-name').value.trim();
        instantiateTemplate({ ...version, referenceInputs: [] }, name, values); await persist();

        const prompt = await api(`/api/projects/${templateOwner}/prompts`, 'POST', { name, templateVersionId: version.id, values });
        if (templateOwner !== context().project?.id) return;
        createPrompt(prompt); $('template-dialog').close(); if ($('variables-dialog').open) $('variables-dialog').close();
      } catch (error) { $('template-create-error').textContent = error.message; }
      finally { button.disabled = false; }
    };
  }
  return { setup, render, createFromSelection: (value, apply) => edit('', false, { value, apply }), applyActiveTemplate: version => updates.open(version, { activeOnly: true, allowRollback: true }), validate: () => resolvedPrompt(draft()) };
}
