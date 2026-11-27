import { isActivePrompt } from './project-prompts.mjs';
const $ = id => document.getElementById(id);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export function createTemplateUpdateUI({ context, persist, api, updatedPrompts, restoreDraft, toast }) {
  let owner, target, plan, preview, records, selection = {}, revisions = [], requestId = 0, choices = new Map();
  const display = v => typeof v === 'string' ? v : JSON.stringify(v, null, 2) ?? '(removed)';
  const current = p => records.find(d => d.id === context().record?.id && d.promptId === p.id) || [...records].reverse().find(d => d.promptId === p.id && d.dirty) || [...records].reverse().find(d => d.promptId === p.id);
  async function open(version, options = {}) {
    requestId++; choices = new Map(); selection = options;
    await persist(); owner = context().project.id; target = version; records = structuredClone(context().drafts || []);
    const project = await api(`/api/projects/${owner}`);
    if (owner !== context().project?.id) return;
    plan = null; preview = null;
    const candidates = (project.prompts || []).filter(p => {
      const d = current(p)?.draft || p.draft || project.jobs.find(j => j.draft.promptId === p.id)?.draft;
      return !p.deletedAt && (!selection.activeOnly || isActivePrompt(p)) && (!selection.promptId || p.id === selection.promptId) && d?.templateSource && (selection.allowTemplateSwitch || d.templateSource.templateId === version.templateId) && (selection.allowTemplateSwitch || selection.allowRollback || d.templateSource.version <= version.version);
    });
    $('template-update-heading').textContent = selection.allowTemplateSwitch ? 'Switch prompt template' : 'Change prompt template version';
    $('template-update-notes').hidden = !version.changeNotes;
    $('template-update-notes').textContent = version.changeNotes || '';
    $('template-update-target').textContent = `${version.name} · switch to v${version.version}${selection.allowTemplateSwitch ? ' · Switching templates: review the content changes below. Variables, references and generation history are preserved.' : ''}`;
    $('template-update-list').innerHTML = candidates.map(p => {
      const d = current(p)?.draft || p.draft || project.jobs.find(j => j.draft.promptId === p.id)?.draft;
      return `<article class="template-update-item"><label class="template-reference-check"><input type="checkbox" data-update-prompt="${p.id}" ${selection.activeOnly || selection.promptId || d.templateSource.version <= version.version ? 'checked' : ''}><strong>${esc(p.name)}</strong> · ${esc(d.templateSource.name)} v${d.templateSource.version} → ${esc(version.name)} v${version.version}</label><div data-update-detail="${p.id}"></div></article>`;
    }).join('') || '<p class="hint">No matching prompts use this template.</p>';
    {
      const scoped = (project.prompts || []).filter(p => !p.deletedAt && (!selection.activeOnly || isActivePrompt(p)) && (!selection.promptId || p.id === selection.promptId));
      const skipped = scoped.filter(p => !candidates.some(c => c.id === p.id));
      if (selection.activeOnly) $('template-update-target').textContent += ' · active prompts only';
      if (skipped.length) $('template-update-list').insertAdjacentHTML('beforeend', `<div class="hint template-update-skipped">${skipped.map(p => { const d = current(p)?.draft || p.draft || project.jobs.find(j => j.draft.promptId === p.id)?.draft; return `<p>${esc(p.name)} — ${d?.templateSource?.versionId === version.id ? `on v${version.version}` : d?.templateSource?.templateId !== version.templateId ? `skipped: uses ${esc(d?.templateSource?.name || 'no template')}; select that prompt and use Switch current prompt to this template` : 'not eligible for this template update'}.</p>`; }).join('')}</div>`);
    }
    // Freeze the exact local drafts used for the preview. Apply checks them again.
    records = candidates.map(p => ({ promptId: p.id, draft: structuredClone(current(p)?.draft || p.draft || project.jobs.find(j => j.draft.promptId === p.id)?.draft) }));
    $('template-update-error').textContent = ''; $('template-update-apply').disabled = true;
    $('template-update-status').textContent = ''; $('template-update-dialog').showModal();
    await autoPreview();
  }
  function input() {
    return { templateVersionId: target.id, ...(selection.activeOnly ? { activeOnly: true } : {}), ...(selection.allowRollback ? { allowRollback: true } : {}), ...(selection.allowTemplateSwitch ? { allowTemplateSwitch: true } : {}), items: [...$('template-update-list').querySelectorAll('[data-update-prompt]:checked')].map(box => ({ ...records.find(r => r.promptId === box.dataset.updatePrompt), choices: Object.fromEntries(Object.entries(choices.get(box.dataset.updatePrompt) || {}).filter(([,value]) => value)) })) };
  }
  async function autoPreview() {
    const request = ++requestId;
    $('template-update-apply').disabled = true; preview = null; plan = null;
    $('template-update-error').textContent = '';
    const nextPlan = input();
    if (!nextPlan.items.length) {
      $('template-update-status').textContent = records.length ? 'Select a prompt to update.' : 'No updates needed for the selected template version.';
      for (const detail of $('template-update-list').querySelectorAll('[data-update-detail]')) detail.innerHTML = '';
      return;
    }
    $('template-update-status').textContent = 'Checking selected prompts…';
    try {
      if (owner !== context().project?.id) throw new Error('The active project changed. Open updates again.');
      const result = await api(`/api/projects/${owner}/template-updates`, 'POST', nextPlan);
      if (request !== requestId || !$('template-update-dialog').open) return;
      plan = nextPlan; preview = result;
      const expanded = new Set([...$('template-update-list').querySelectorAll('details[open][data-change-key]')].map(el => el.dataset.changeKey));
      for (const detail of $('template-update-list').querySelectorAll('[data-update-detail]')) detail.innerHTML = '';
      for (const item of preview.items) {
        const detail = [...$('template-update-list').querySelectorAll('[data-update-detail]')].find(d => d.dataset.updateDetail === item.promptId);
        const remaining = item.conflicts.filter(c => !c.choice).length;
        const conflictSummary = remaining ? `${remaining} unresolved content conflict${remaining === 1 ? '' : 's'}` : item.conflicts.length ? `${item.conflicts.length} resolved content conflict${item.conflicts.length === 1 ? '' : 's'}` : '0 content conflicts';
        detail.innerHTML = `<p class="hint">${item.changes.length} change${item.changes.length === 1 ? '' : 's'} · ${conflictSummary}</p>` + item.changes.map(c => {
          const key = item.promptId + ':' + c.key;
          const chosen = item.conflicts.find(x => x.key === c.key)?.choice;
          const option = (value, label, text) => `<div ${c.conflict ? `role="button" tabindex="0" data-conflict-option="${value}" aria-label="${label}" aria-pressed="${chosen===value}" class="conflict-option"` : ''}><small>${label}</small><pre>${esc(display(text))}</pre></div>`;
          return `<details data-change-key="${esc(key)}" ${c.conflict || expanded.has(key) ? 'open' : ''}><summary>${esc(c.label)}${c.conflict ? ' · Edited independently' : ''}</summary><div class="template-update-diff">${option('keep','Current',c.before)}${option('template','Template revision',c.incoming === undefined ? c.after : c.incoming)}</div>${c.conflict ? `<label>Resolve this change<select data-conflict="${esc(c.key)}"><option value="">Choose…</option><option value="keep" ${item.conflicts.find(x => x.key === c.key)?.choice === 'keep' ? 'selected' : ''}>Keep prompt edit</option><option value="template" ${item.conflicts.find(x => x.key === c.key)?.choice === 'template' ? 'selected' : ''}>Use template revision</option></select></label>` : ''}</details>`;
        }).join('') + `<details><summary>Resulting prompt</summary><pre>${esc(item.expandedPrompt)}</pre></details>`;
      }
      for (const item of preview.skipped || []) {
        const detail = [...$('template-update-list').querySelectorAll('[data-update-detail]')].find(d => d.dataset.updateDetail === item.promptId);
        if (detail) detail.innerHTML = `<p class="hint">Content matches v${target.version}; no update needed. Prompt values, assets and settings are preserved.</p>`;
      }
      const unresolved = preview.items.reduce((n,item) => n + item.conflicts.filter(c => !c.choice).length, 0);
      $('template-update-error').textContent = preview.errors.map(e => `${e.name}: ${e.message}`).join('\n') || (unresolved ? `${unresolved} content conflict${unresolved === 1 ? '' : 's'}: choose which text to keep in the expanded sections. The preview refreshes automatically.` : '');
      $('template-update-status').textContent = `${preview.items.length} prompt${preview.items.length === 1 ? '' : 's'} to update${preview.skipped?.length ? ` · ${preview.skipped.length} already current (skipped)` : ''}`;
      $('template-update-apply').disabled = !preview.valid || !preview.items.length;
    } catch (error) {
      if (request !== requestId || !$('template-update-dialog').open) return;
      $('template-update-status').textContent = ''; $('template-update-error').textContent = error.message;
    }
  }

  function setup() {
    $('template-update-history').onclick = async () => {
      try {
        const id = context().project.id;
        await persist(); const p = await api(`/api/projects/${id}`);
        if (id !== context().project?.id) return;
        revisions = (p.promptRevisions || []).slice().reverse(); owner = id;
        $('template-history-choice').innerHTML = revisions.map((r, i) => `<option value="${i}">${esc(p.prompts.find(p => p.id === r.promptId)?.name || r.draft.title)} · ${esc(new Date(r.createdAt).toLocaleString())} · before template update</option>`).join('');
        $('template-history-open').disabled = !revisions.length;
        $('template-history-preview').textContent = revisions[0] ? display(revisions[0].draft.sections.map(s => [s.title, s.text].join('\n')).join('\n\n')) : 'No previous prompt drafts yet.';
        $('template-history-dialog').showModal();
      } catch (e) { toast(e.message, true); }
    };
    $('template-history-choice').onchange = () => { const r = revisions[Number($('template-history-choice').value)]; $('template-history-preview').textContent = r.draft.sections.map(s => [s.title, s.text].join('\n')).join('\n\n'); };
    $('template-history-open').onclick = () => {
      if (owner !== context().project?.id) return toast('Open previous drafts again for this project.', true);
      restoreDraft(revisions[Number($('template-history-choice').value)]);
      $('template-history-dialog').close(); $('template-dialog').close();
    };
    $('template-update-dialog').addEventListener('close', () => { requestId++; });
    $('template-update-list').onclick = event => {
      const option = event.target.closest('[data-conflict-option]'); if (!option) return;
      const field = option.closest('details').querySelector('[data-conflict]'); if (!field) return;
      for (const sibling of option.parentElement.querySelectorAll('[data-conflict-option]')) sibling.setAttribute('aria-pressed',String(sibling===option));
      field.value = option.dataset.conflictOption;
      field.dispatchEvent(new Event('change',{bubbles:true}));
    };
    $('template-update-list').onkeydown = event => {
      if (event.target.matches('[data-conflict-option]') && ['Enter',' '].includes(event.key)) { event.preventDefault(); event.target.click(); }
    };
    $('template-update-list').onchange = event => {
      const field = event.target.closest('[data-conflict]');
      if (field) {
        const id = field.closest('article').querySelector('[data-update-prompt]').dataset.updatePrompt;
        choices.set(id, { ...choices.get(id), [field.dataset.conflict]: field.value });
      }
      void autoPreview();
    };
    $('template-update-apply').onclick = async () => {
      const button = $('template-update-apply'); button.disabled = true;
      try {
        if (!preview?.valid || !plan || !preview.items.length) return;
        const submittedPlan = plan, submittedPreview = preview, submittedRequest = requestId;
        await persist();
        if (requestId !== submittedRequest || plan !== submittedPlan || preview !== submittedPreview) throw new Error('The selection changed. Review the refreshed preview before applying.');
        if (owner !== context().project?.id) throw new Error('The active project changed. Open updates again.');
        for (const item of submittedPlan.items) {
          const p = context().project.prompts.find(p => p.id === item.promptId);
          const live = (context().drafts || []).find(d => d.id === context().record?.id && d.promptId === p.id) || [...(context().drafts || [])].reverse().find(d => d.promptId === p.id && d.dirty) || [...(context().drafts || [])].reverse().find(d => d.promptId === p.id);
          if (live && JSON.stringify(live.draft) !== JSON.stringify(item.draft)) throw new Error('A prompt changed after preview. Close and reopen updates.');
        }
        const result = await api(`/api/projects/${owner}/template-updates`, 'POST', { ...plan, dryRun: false, previewToken: preview.previewToken });
        if (owner === context().project?.id) updatedPrompts(result.updated);
        $('template-update-dialog').close(); $('template-dialog').close(); $('project-prompts-dialog').close();
        toast(`${result.updated.length} prompts updated. Previous drafts were backed up; generations are unchanged.`);
      } catch (e) { $('template-update-error').textContent = e.message; }
    };
  }
  return { open, setup };
}
