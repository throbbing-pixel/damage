import { isActivePrompt } from './project-prompts.mjs';
const $ = id => document.getElementById(id);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export function createTemplateUpdateUI({ context, persist, api, updatedPrompts, restoreDraft, toast }) {
  let owner, target, plan, preview, records, selection = {}, revisions = [];
  const display = v => typeof v === 'string' ? v : JSON.stringify(v, null, 2) ?? '(removed)';
  const current = p => records.find(d => d.id === context().record?.id && d.promptId === p.id) || [...records].reverse().find(d => d.promptId === p.id && d.dirty) || [...records].reverse().find(d => d.promptId === p.id);
  async function open(version, options = {}) {
    selection = options;
    await persist(); owner = context().project.id; target = version; records = structuredClone(context().drafts || []);
    const project = await api(`/api/projects/${owner}`);
    if (owner !== context().project?.id) return;
    plan = null; preview = null;
    const candidates = (project.prompts || []).filter(p => {
      const d = current(p)?.draft || p.draft || project.jobs.find(j => j.draft.promptId === p.id)?.draft;
      return !p.deletedAt && (!selection.activeOnly || isActivePrompt(p)) && (!selection.promptId || p.id === selection.promptId) && d?.templateSource?.templateId === version.templateId && d.templateSource.version !== version.version && (selection.allowRollback || d.templateSource.version < version.version);
    });
    $('template-update-notes').hidden = !version.changeNotes;
    $('template-update-notes').textContent = version.changeNotes || '';
    $('template-update-target').textContent = `${version.name} · switch to v${version.version}`;
    $('template-update-list').innerHTML = candidates.map(p => {
      const d = current(p)?.draft || p.draft || project.jobs.find(j => j.draft.promptId === p.id)?.draft;
      return `<article class="template-update-item"><label class="template-reference-check"><input type="checkbox" data-update-prompt="${p.id}" ${selection.activeOnly || selection.promptId || d.templateSource.version < version.version ? 'checked' : ''}><strong>${esc(p.name)}</strong> · v${d.templateSource.version} → v${version.version}</label><div data-update-detail="${p.id}"></div></article>`;
    }).join('') || '<p class="hint">No matching prompts use a different version of this template.</p>';
    if (selection.activeOnly) {
      const skipped = (project.prompts || []).filter(isActivePrompt).filter(p => !candidates.some(c => c.id === p.id));
      $('template-update-target').textContent += ' · active prompts only';
      if (skipped.length) $('template-update-list').insertAdjacentHTML('beforeend', `<p class="hint">Skipped ${skipped.length} active prompts already on this version or belonging to a different template: ${skipped.map(p => esc(p.name)).join(', ')}.</p>`);
    }
    // Freeze the exact local drafts used for the preview. Apply checks them again.
    records = candidates.map(p => ({ promptId: p.id, draft: structuredClone(current(p)?.draft || p.draft || project.jobs.find(j => j.draft.promptId === p.id)?.draft) }));
    $('template-update-error').textContent = ''; $('template-update-apply').disabled = true;
    $('template-update-preview').disabled = !$('template-update-list').querySelector('[data-update-prompt]:checked'); $('template-update-dialog').showModal();
  }
  function input() {
    return { templateVersionId: target.id, ...(selection.activeOnly ? { activeOnly: true } : {}), ...(selection.allowRollback ? { allowRollback: true } : {}), items: [...$('template-update-list').querySelectorAll('[data-update-prompt]:checked')].map(box => ({ ...records.find(r => r.promptId === box.dataset.updatePrompt), choices: Object.fromEntries([...box.closest('article').querySelectorAll('[data-conflict]')].filter(s => s.value).map(s => [s.dataset.conflict, s.value])) })) };
  }
  async function runPreview() {
    if (owner !== context().project?.id) throw new Error('The active project changed. Open updates again.');
    plan = input();
    preview = await api(`/api/projects/${owner}/template-updates`, 'POST', plan);
    for (const detail of $('template-update-list').querySelectorAll('[data-update-detail]')) detail.innerHTML = '';
    for (const item of preview.items) {
      const detail = [...$('template-update-list').querySelectorAll('[data-update-detail]')].find(d => d.dataset.updateDetail === item.promptId);
      detail.innerHTML = `<p class="hint">${item.changes.length} changes · ${item.conflicts.length} conflicts</p>` + item.changes.map(c => `<details><summary>${esc(c.label)}${c.conflict ? ' · Edited independently' : ''}</summary><div class="template-update-diff"><div><small>Current</small><pre>${esc(display(c.before))}</pre></div><div><small>Template revision</small><pre>${esc(display(c.incoming === undefined ? c.after : c.incoming))}</pre></div></div>${c.conflict ? `<label>Resolve this change<select data-conflict="${esc(c.key)}"><option value="">Choose…</option><option value="keep" ${item.conflicts.find(x => x.key === c.key)?.choice === 'keep' ? 'selected' : ''}>Keep prompt edit</option><option value="template" ${item.conflicts.find(x => x.key === c.key)?.choice === 'template' ? 'selected' : ''}>Use template revision</option></select></label>` : ''}</details>`).join('') + `<details><summary>Resulting prompt</summary><pre>${esc(item.expandedPrompt)}</pre></details>`;
    }
    $('template-update-error').textContent = preview.errors.map(e => `${e.name}: ${e.message}`).join('\n') || (preview.valid ? '' : 'Choose how to resolve each conflict, then preview again.');
    $('template-update-apply').disabled = !preview.valid;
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
    $('template-update-list').onchange = () => { $('template-update-apply').disabled = true; $('template-update-preview').disabled = !$('template-update-list').querySelector('[data-update-prompt]:checked'); };
    $('template-update-preview').onclick = async () => {
      const button = $('template-update-preview'); button.disabled = true;
      try { await runPreview(); } catch (e) { $('template-update-error').textContent = e.message; $('template-update-apply').disabled = true; }
      finally { button.disabled = false; }
    };
    $('template-update-apply').onclick = async () => {
      const button = $('template-update-apply'); button.disabled = true;
      try {
        await persist();
        if (owner !== context().project?.id) throw new Error('The active project changed. Open updates again.');
        for (const item of plan.items) {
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
