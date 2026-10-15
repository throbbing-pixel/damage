import { variableNames, validateVariables, instantiateTemplate, resolvedPrompt } from './variables.mjs';
const $ = id => document.getElementById(id);
const escape = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export function createVariableUI({ context, changed, persist, api, createPrompt, toast }) {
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
  async function openTemplates() {
    const id = context().project.id;
    await persist(); templates = await api(`/api/projects/${id}/templates`);
    if (id !== context().project?.id) return;
    templateOwner = id;
    $('template-choice').innerHTML = templates.map(v => `<option value="${v.id}">${escape(v.name)} · v${v.version}</option>`).join('');
    $('template-empty').hidden = Boolean(templates.length); $('template-create-form').hidden = !templates.length;
    templateChanged(); $('template-dialog').showModal();
  }
  function templateChanged() {
    const version = templates.find(v => v.id === $('template-choice').value);
    $('template-create-error').textContent = '';
    $('template-prompt-name').value = version ? version.name + ' — variation' : '';
    $('template-values').innerHTML = (version?.draft.variables || []).map((v, i) => `<label>{${escape(v.name)}}${v.required ? ' · Required' : ''}${control(v, i, true)}</label>`).join('');
  }
  function openSave() {
    $('template-save-name').value = draft().templateSource?.name || draft().title || '';
    $('template-save-error').textContent = ''; $('save-template-dialog').showModal();
  }
  function setup() {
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
    $('save-template').onclick = $('template-save-current').onclick = openSave;
    $('template-choice').onchange = templateChanged;
    $('template-values').onchange = () => { $('template-create-error').textContent = ''; };
    $('template-prompt-name').oninput = () => { $('template-create-error').textContent = ''; };
    $('save-template-form').onsubmit = async e => {
      e.preventDefault(); const button = e.submitter; button.disabled = true;
      try {
        const id = context().project.id; await persist();
        const missing = variableNames(draft()).filter(n => !draft().variables?.some(v => v.name === n));
        if (missing.length) throw new Error('Define these variables first: ' + missing.map(n => `{${n}}`).join(', '));
        const version = await api(`/api/projects/${id}/templates`, 'POST', { name: $('template-save-name').value, draft: draft() });
        $('save-template-dialog').close(); toast(`${version.name} v${version.version} saved.`);
        if ($('template-dialog').open && context().project?.id === id) { $('template-dialog').close(); await openTemplates(); }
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
        instantiateTemplate(version, name, values); await persist();
        const prompt = await api(`/api/projects/${templateOwner}/prompts`, 'POST', { name, templateVersionId: version.id, values });
        if (templateOwner !== context().project?.id) return;
        createPrompt(prompt); $('template-dialog').close(); if ($('variables-dialog').open) $('variables-dialog').close();
      } catch (error) { $('template-create-error').textContent = error.message; }
      finally { button.disabled = false; }
    };
  }
  return { setup, render, validate: () => resolvedPrompt(draft()) };
}
