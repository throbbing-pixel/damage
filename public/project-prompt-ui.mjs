import { isActivePrompt, selectPromptRange } from './project-prompts.mjs';
const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export function createProjectPromptUI({ context, persist, api, updated, applyTemplate }) {
  let owner, project, selected = [], anchor = null;
  const rows = () => (project?.prompts || []).filter(p => !p.deletedAt && ($('manage-show-archived').checked || isActivePrompt(p)));
  function render() {
    const visible = rows(), all = (project?.prompts || []).filter(p => !p.deletedAt), picks = all.filter(p => selected.includes(p.id));
    $('manage-prompt-list').innerHTML = visible.map(p => `<button type="button" role="option" aria-selected="${selected.includes(p.id)}" data-manage-prompt="${p.id}" class="managed-prompt ${isActivePrompt(p) ? '' : 'is-archived'} ${selected.includes(p.id) ? 'selected' : ''}"><span>${esc(p.name)}</span><small>${isActivePrompt(p) ? 'Active' : 'Archived'}</small></button>`).join('') || '<p class="hint">No prompts to show.</p>';
    $('manage-prompt-count').textContent = `${all.filter(isActivePrompt).length} active · ${all.filter(p => p.archivedAt).length} archived · ${picks.length} selected`;
    $('archive-prompts').disabled = !picks.some(isActivePrompt);
    $('restore-prompts').disabled = !picks.some(p => p.archivedAt);
    $('apply-active-template').disabled = !all.some(isActivePrompt) || !project?.templates?.some(v => !v.deletedAt);
  }
  async function open() {
    await persist(); owner = context().project.id;
    project = await api(`/api/projects/${owner}`);
    if (context().project?.id !== owner) return;
    selected = project.prompts?.some(p => p.id === context().promptId) ? [context().promptId] : []; anchor = selected[0] || null;
    $('manage-project-title').textContent = `Manage ${project.name}`; $('manage-project-name').value = project.name;
    $('manage-show-archived').checked = true; $('manage-prompt-error').textContent = '';
    const templates = (project.templates || []).filter(v => !v.deletedAt).sort((a,b) => b.version - a.version);
    $('manage-template-choice').innerHTML = templates.map(v => `<option value="${v.id}">${esc(v.name)} · v${v.version}</option>`).join('') || '<option value="">No templates yet</option>';
    const source = context().project.draft.templateSource;
    const latest = templates.find(t => t.templateId === source?.templateId);
    if (latest) $('manage-template-choice').value = latest.id;
    render(); $('project-prompts-dialog').showModal();
  }
  async function archive(archived) {
    if (context().project?.id !== owner) throw new Error('Open management again for the active project.');
    const ids = project.prompts.filter(p => selected.includes(p.id) && !p.deletedAt && Boolean(p.archivedAt) !== archived).map(p => p.id);
    const result = await api(`/api/projects/${owner}/prompt-status`, 'PATCH', { promptIds: ids, archived });
    for (const prompt of result.prompts) Object.assign(project.prompts.find(p => p.id === prompt.id), prompt, { archivedAt: prompt.archivedAt || null });
    await updated(result.prompts); render();
  }
  const safe = fn => async event => { try { await fn(event); } catch(error) { $('manage-prompt-error').textContent = error.message; } };
  function setup() {
    $('manage-prompt-list').onclick = event => {
      const button = event.target.closest('[data-manage-prompt]'); if (!button) return;
      ({ selected, anchor } = selectPromptRange(rows(), selected, anchor, button.dataset.managePrompt, event)); render();
      $('manage-prompt-list').querySelector(`[data-manage-prompt="${button.dataset.managePrompt}"]`)?.focus();
    };
    $('manage-prompt-list').onkeydown = event => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a') { event.preventDefault(); selected = rows().map(p => p.id); render(); }
    };
    $('manage-show-archived').onchange = () => { selected = selected.filter(id => rows().some(p => p.id === id)); render(); };
    $('archive-prompts').onclick = safe(async e => { e.target.disabled = true; try { await archive(true); } finally { render(); } });
    $('restore-prompts').onclick = safe(async e => { e.target.disabled = true; try { await archive(false); } finally { render(); } });
    $('manage-project-name').onchange = safe(async e => {
      const renamed = await api(`/api/projects/${owner}`, 'PATCH', { name: e.target.value });
      project.name = renamed.name; await updated([], renamed.name); $('manage-project-title').textContent = `Manage ${renamed.name}`;
    });
    $('apply-active-template').onclick = safe(async () => {
      const template = project.templates.find(v => v.id === $('manage-template-choice').value);
      await applyTemplate(template); // Existing preview/conflict workflow, before any content changes.
    });
  }
  return { open, setup };
}
