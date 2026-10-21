import { savedTemplateDiffers } from './prompt-drafts.mjs';
import { createTemplateUpdateUI } from './template-update-ui.mjs';
import { variableNames, validateVariables, instantiateTemplate, resolvedPrompt } from './variables.mjs';
const $ = id => document.getElementById(id);
const escape = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export function createVariableUI({ context, changed, persist, api, createPrompt, editTemplate, updatedPrompts, restoreDraft, openLatestSaved, openPreviousLocal, editChecklist, toast }) {
  const updates = createTemplateUpdateUI({ context, persist, api, updatedPrompts, restoreDraft, toast });
  let saveTarget = null, saveOwner = null;
  let timer, owner = '', ignored = new Set(), editing = null, templates = [], templateOwner;
  const key = () => { const c = context(); return `${c.project?.id}:${c.record?.id}`; };
  const draft = () => context().project?.draft;
  const modalOpen = () => Boolean(document.querySelector('dialog[open]'));
  function render() {
    const d = draft();
    $('open-variables').disabled = $('open-templates').disabled = !d;
    $('variable-count').textContent = d?.variables?.length || 0;
    const source = d?.templateSource;
    $('template-origin').hidden = !source;
    $('template-origin').textContent = source ? `Template: ${source.name} · v${source.version}` : '';
    const { project, record } = context(), prompt = project?.prompts?.find(p => p.id === record?.promptId);
    const newer = savedTemplateDiffers(prompt, d), previous = record?.savedDraftBackups?.at(-1);
    $('saved-prompt-status').hidden = !newer && !previous;
    $('saved-prompt-message').textContent = newer ? `The saved prompt is v${prompt.draft.templateSource.version}. You’re viewing ${record.explicitHistory ? 'a previous' : 'a local'} v${d.templateSource.version} draft; its content has been preserved.` : previous ? 'Latest saved prompt loaded. Your previous local draft is preserved.' : '';
    $('open-latest-saved-prompt').hidden = !newer;
    $('open-latest-saved-prompt').textContent = newer ? `Open latest saved · v${prompt.draft.templateSource.version}` : 'Open latest saved';
    $('open-previous-local-draft').hidden = newer || !previous;
    clearTimeout(timer); timer = setTimeout(detect, 650);
  }
  function detect() {
    if (!draft()) return;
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
  function edit(name = '', detected = false) {
    const existing = draft().variables?.find(v => v.name === name);
    editing = { original: existing?.name, name, owner: key() };
    $('variable-definition-heading').textContent = existing ? `Edit {${name}}` : 'Create variable';
    $('variable-detected-message').textContent = detected ? `Found {${name}} in this prompt. Define its value and available choices.` : 'Lists use one complete value per line, such as C4 (261.63 Hz).';
    $('variable-name').value = name; $('variable-name').readOnly = Boolean(existing || detected);
    $('variable-type').value = existing?.type || 'text';
    $('variable-options').value = existing?.options?.join('\n') || '';
    for (const part of ['min', 'max', 'step']) $('variable-' + part).value = existing?.[part] ?? ({ min: 0, max: 100, step: 1 }[part]);
    $('variable-value').value = existing?.value || ''; $('variable-default').value = existing?.defaultValue || '';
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
    for (const id of ['template-apply-active', 'template-update-prompts', 'template-edit', 'template-review-checklist', 'template-create']) $(id).disabled = deleted;
    $('template-delete-version').disabled = deleted; $('template-restore-version').hidden = !version?.deletedAt;
    const source = draft()?.templateSource;
    $('template-current-source').textContent = source ? `Current prompt uses ${source.name} · v${source.version}. Choosing another version here does not change the prompt until you apply it.` : 'This prompt is not linked to a template yet.';
    $('template-switch-current').disabled = deleted || !context().record?.promptId || !version || source?.templateId !== version.templateId || source.versionId === version.id;
    $('template-revision-notes').hidden = !version?.changeNotes;
    $('template-revision-notes-text').textContent = version?.changeNotes || '';
    $('template-create-error').textContent = '';
    $('template-prompt-name').value = version ? version.name + ' — variation' : '';
    $('template-values').innerHTML = (version?.draft.variables || []).map((v, i) => `<label>{${escape(v.name)}}${v.required ? ' · Required' : ''}${control(v, i, true)}</label>`).join('');
    $('template-reference-values').innerHTML = (version?.referenceInputs || []).map(input => {
      const current = input.defaultReference || version.draft.assetAliases.find(a => a.id === input.id);
      return `<div class="template-reference-row"><div class="template-reference-preview">${preview(current)}</div><label>@${escape(input.id)}<select data-template-reference="${escape(input.id)}" aria-label="Asset for @${escape(input.id)}"><option value="default">Default — ${escape(current?.name || current?.elementTitle || 'Current selection')}</option>${mediaOptions(version.draft)}</select></label></div>`;
    }).join('');
    $('template-reference-values').hidden = !version?.referenceInputs?.length;
  }
  function mediaChoices(d = draft()) {
    const { project, elements = [], humans = [] } = context();
    const choices = new Map();
    const keyFor = a => `${a.source || 'local'}:${a.source === 'element' ? a.elementId : a.assetId}`;
    for (const a of d?.assetAliases || []) if (a.assetId) choices.set(keyFor(a), { ...a, label: `${a.source === 'element' ? 'Element' : a.source === 'human' ? 'RH' : 'Asset'} · ${a.elementTitle || a.name || a.id}` });
    for (const a of project.assets || []) choices.set('local:' + a.id, { source: 'local', assetId: a.id, name: a.name, label: `Asset · ${a.name}`, mediaType: a.mime.startsWith('video/') ? 'Video' : a.mime.startsWith('audio/') ? 'Audio' : 'Image' });
    for (const a of humans) choices.set('human:' + a.id, { source: 'human', assetId: a.id, name: a.name, label: `RH · ${a.name}`, mediaType: a.type });
    for (const e of elements) if (e.asset) choices.set('element:' + e.id, { source: 'element', elementId: e.id, elementVersionId: e.versionId, assetId: e.asset.id, name: e.name, label: `Element · ${e.name}`, mediaType: e.asset.mime.startsWith('video/') ? 'Video' : e.asset.mime.startsWith('audio/') ? 'Audio' : 'Image' });
    return choices;
  }
  function mediaOptions(d) { return [...mediaChoices(d)].map(([key, a]) => `<option value="${escape(key)}">${escape(a.label)}</option>`).join(''); }
  function preview(a) {
    if (!a?.assetId) return '<span>No asset</span>';
    const url = a.source === 'element' ? `/api/element-library/${a.elementId}/asset?version=${a.elementVersionId}&asset=${a.assetId}` : a.source === 'human' ? `/api/library/${encodeURIComponent(a.assetId)}/preview` : `/api/projects/${context().project.id}/assets/${a.assetId}/file`;
    return a.mediaType === 'Audio' ? '<span>Audio</span>' : a.mediaType === 'Video' ? `<video muted preload="metadata" src="${escape(url)}#t=0.1"></video>` : `<img src="${escape(url)}" alt="${escape(a.name || 'Reference asset')}">`;
  }
  function nextVersionChanged() {
    const enabled = $('template-next-version').checked && saveTarget;
    $('template-save-name').disabled = Boolean(enabled);
    $('template-save-name').value = enabled ? `${saveTarget.name} · v${saveTarget.version + 1}` : saveTarget?.name || draft().title || '';
    $('template-version-hint').textContent = enabled ? 'Adds a version to this template; older versions remain available.' : 'Enter a new template name to create a separate template.';
  }
  async function openSave() {
    saveOwner = context().project.id;
    templates = await api(`/api/projects/${saveOwner}/templates?includeDeleted=true`);
    if (saveOwner !== context().project?.id) return;
    const family = draft().templateSource?.templateId;
    saveTarget = templates.filter(v => family ? v.templateId === family : v.name === draft().title).sort((a,b) => b.version - a.version)[0] || null;
    $('template-next-version').disabled = !saveTarget;
    $('template-next-version').checked = Boolean(saveTarget);
    nextVersionChanged();
    $('template-change-notes').value = '';
    const source = templates.find(v => v.id === draft().templateSource?.versionId);
    $('template-save-references').innerHTML = (draft().assetAliases || []).map(a => {
      const configured = source?.referenceInputs?.some(input => input.id === a.id);
      return `<div class="template-reference-row"><div class="template-reference-preview">${preview(a)}</div><div class="template-reference-fields"><label class="template-reference-check"><input type="checkbox" data-configure-reference="${escape(a.id)}" ${configured ? 'checked' : ''}>Configure @${escape(a.id)} when creating a prompt</label><label>Default asset<select data-reference-default="${escape(a.id)}" aria-label="Default asset for @${escape(a.id)}" ${configured ? '' : 'disabled'}><option value="current">Current selection — ${escape(a.elementTitle || a.name || 'No asset')}</option>${mediaOptions(draft())}</select></label></div></div>`;
    }).join('') || '<p class="hint">Add references to this prompt to make their assets configurable.</p>';
    $('template-save-error').textContent = ''; $('save-template-dialog').showModal();
  }
  function setup() {
    updates.setup();
    $('open-latest-saved-prompt').onclick = () => openLatestSaved().catch(e => toast(e.message, true));
    $('open-previous-local-draft').onclick = () => openPreviousLocal().catch(e => toast(e.message, true));
    $('template-edit').onclick = async () => {
      try {
        if (templateOwner !== context().project?.id) throw new Error('Open templates again for the active project.');
        await persist();
        const version = templates.find(v => v.id === $('template-choice').value);
        $('template-dialog').close(); if ($('variables-dialog').open) $('variables-dialog').close();
        editTemplate(version); toast('Editing a template copy. Use Save as template to create the next version.');
      } catch (e) { toast(e.message, true); }
    };
    $('template-review-checklist').onclick = () => editChecklist(templates.find(v => v.id === $('template-choice').value), version => { templates.unshift(version); $('template-choice').insertAdjacentHTML('afterbegin', `<option value="${version.id}">${escape(version.name)} · v${version.version}</option>`); $('template-choice').value = version.id; templateChanged(); });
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
    $('template-switch-current').onclick = () => updates.open(templates.find(v => v.id === $('template-choice').value), { promptId: context().record?.promptId, allowRollback: true }).catch(e => toast(e.message, true));
    $('open-variables').onclick = () => { owner = key(); renderList(); $('variables-dialog').showModal(); };
    $('add-variable').onclick = () => edit();
    $('variable-type').onchange = typeChanged;
    $('variable-definition-form').onsubmit = e => {
      e.preventDefault();
      if (editing?.owner !== key()) return $('variable-definition-dialog').close();
      try {
        const name = $('variable-name').value.trim(), type = $('variable-type').value;
        const value = { name, type, required: $('variable-required').checked, value: $('variable-value').value, defaultValue: $('variable-default').value, ...(type === 'list' ? { options: $('variable-options').value.split('\n').map(s => s.trim()).filter(Boolean) } : {}), ...(type === 'number' ? Object.fromEntries(['min', 'max', 'step'].map(p => [p, Number($('variable-' + p).value)])) : {}) };
        draft().variables = validateVariables([...(draft().variables || []).filter(v => v.name !== editing.original), value]);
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
    $('template-save-references').onchange = e => {
      if (e.target.hasAttribute('data-configure-reference')) {
        const select = [...$('template-save-references').querySelectorAll('[data-reference-default]')].find(s => s.dataset.referenceDefault === e.target.dataset.configureReference);
        select.disabled = !e.target.checked;
      }
      const row = e.target.closest('.template-reference-row'), select = row?.querySelector('[data-reference-default]');
      if (select) row.querySelector('.template-reference-preview').innerHTML = preview(select.value === 'current' ? draft().assetAliases.find(a => a.id === select.dataset.referenceDefault) : mediaChoices().get(select.value));
    };
    $('template-reference-values').onchange = e => {
      $('template-create-error').textContent = '';
      const version = templates.find(v => v.id === $('template-choice').value), id = e.target.dataset.templateReference;
      const input = version.referenceInputs.find(input => input.id === id);
      e.target.closest('.template-reference-row').querySelector('.template-reference-preview').innerHTML = preview(e.target.value === 'default' ? input.defaultReference || version.draft.assetAliases.find(a => a.id === id) : mediaChoices(version.draft).get(e.target.value));
    };
    $('template-prompt-name').oninput = () => { $('template-create-error').textContent = ''; };
    $('save-template-form').onsubmit = async e => {
      e.preventDefault(); const button = e.submitter; button.disabled = true;
      try {
        const id = context().project.id; if (id !== saveOwner) throw new Error('Open Save as template again for this project.'); await persist();
        const missing = variableNames(draft()).filter(n => !draft().variables?.some(v => v.name === n));
        if (missing.length) throw new Error('Define these variables first: ' + missing.map(n => `{${n}}`).join(', '));
        const referenceInputs = [...$('template-save-references').querySelectorAll('[data-configure-reference]:checked')].map(input => ({ id: input.dataset.configureReference, defaultKey: [...$('template-save-references').querySelectorAll('[data-reference-default]')].find(s => s.dataset.referenceDefault === input.dataset.configureReference).value }));
        const version = await api(`/api/projects/${id}/templates`, 'POST', { name: $('template-next-version').checked ? saveTarget.name : $('template-save-name').value, nextVersion: $('template-next-version').checked, ...($('template-next-version').checked ? { templateId: saveTarget.templateId, expectedVersionId: saveTarget.id } : {}), draft: draft(), referenceInputs, changeNotes: $('template-change-notes').value });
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
        const values = Object.fromEntries([...$('template-values').querySelectorAll('[data-template-value]')].map(input => [version.draft.variables[Number(input.dataset.templateValue)].name, input.value]));
        const name = $('template-prompt-name').value.trim();
        instantiateTemplate({ ...version, referenceInputs: [] }, name, values); await persist();
        const references = Object.fromEntries([...$('template-reference-values').querySelectorAll('[data-template-reference]')].map(input => [input.dataset.templateReference, input.value]));
        const prompt = await api(`/api/projects/${templateOwner}/prompts`, 'POST', { name, templateVersionId: version.id, values, references });
        if (templateOwner !== context().project?.id) return;
        createPrompt(prompt); $('template-dialog').close(); if ($('variables-dialog').open) $('variables-dialog').close();
      } catch (error) { $('template-create-error').textContent = error.message; }
      finally { button.disabled = false; }
    };
  }
  return { setup, render, applyActiveTemplate: version => updates.open(version, { activeOnly: true, allowRollback: true }), validate: () => resolvedPrompt(draft()) };
}
