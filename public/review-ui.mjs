import { criteriaFor, reviewSummary, validateCriteria } from './reviews.mjs';
const $ = id => document.getElementById(id);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export function createReviewUI({ context, api, refresh, toast, changed }) {
  let shown = '', checklist = [], owner, preview, applyScope = {}, currentJobId, queue = Promise.resolve();
  const timers = new Map(), revisions = new Map();
  function save(job, criterionId, patch, status) {
    const projectId = context().project.id, key = `${projectId}:${job.id}:${criterionId || 'notes'}`;
    const revision = (revisions.get(key) || 0) + 1; revisions.set(key, revision);
    if (criterionId) { job.reviews ||= {}; job.reviews[criterionId] = { value: null, comment: '', ...job.reviews[criterionId], ...patch }; }
    else job.notes = patch.notes;
    const pending = timers.get(key);
    patch = { ...pending?.patch, ...patch };
    status.textContent = 'Saving…'; clearTimeout(pending?.timer); timers.delete(key);
    const send = () => {
      timers.delete(key);
      queue = queue.then(async () => {
        try {
          const saved = await api(`/api/projects/${projectId}/jobs/${job.id}${criterionId ? '/review' : ''}`, 'PATCH', criterionId ? { criterionId, ...patch } : patch);
          if (revisions.get(key) === revision) {
            const current = context().project?.id === projectId && context().project.jobs.find(j => j.id === job.id);
            if (current) { if (criterionId) { current.reviews ||= {}; current.reviews[criterionId] = saved.reviews[criterionId]; } else current.notes = saved.notes; }
            status.textContent = 'Saved'; changed();
          }
        } catch (error) { status.textContent = 'Not saved: ' + error.message; toast(error.message, true); }
      });
    };
    // Send result choices immediately. Comments/notes save on pause or blur.
    if (Object.hasOwn(patch, 'value')) send();
    else timers.set(key, { timer: setTimeout(send, 400), send, patch });
  }
  function flush() { for (const pending of [...timers.values()]) { clearTimeout(pending.timer); pending.send(); } }
  function render(job) {
    const panel = $('generation-review');
    if (shown === job?.id && panel.contains(document.activeElement)) { const summary = panel.querySelector('.review-summary'); if (summary && job) summary.textContent = reviewSummary(job); return; }
    shown = job?.id;
    if (!job) { panel.innerHTML = '<p class="hint">Select a take to review it.</p>'; return; }
    const criteria = criteriaFor(job);
    panel.innerHTML = `<p class="review-summary">${esc(reviewSummary(job))}</p>${criteria.length ? '' : '<p class="hint">No checklist yet. Use Checklist above to define project criteria and apply them to existing takes.</p>'}${criteria.map(c => {
      const result = job.reviews?.[c.id] || {}, value = result.value;
      const choices = c.type === 'binary' ? [['pass','Pass'],['fail','Fail']] : [1,2,3,4,5].map(n => [String(n), `${n}/5`]);
      return `<section class="review-item"><div class="review-item-heading"><strong>${esc(c.name)}</strong><select data-review-value="${esc(c.id)}" aria-label="Result for ${esc(c.name)}"><option value="" ${value == null ? 'selected' : ''}>Unreviewed</option>${choices.map(([v,label]) => `<option value="${v}" ${String(value) === v ? 'selected' : ''}>${label}</option>`).join('')}<option value="uncertain" ${value === 'uncertain' ? 'selected' : ''}>Can’t tell</option></select></div>${c.expected ? `<p class="review-expected">Expected: ${esc(c.expected)}</p>` : ''}${c.guidance ? `<p class="hint">${esc(c.guidance)}</p>` : ''}<textarea data-review-comment="${esc(c.id)}" aria-label="Comment for ${esc(c.name)}" rows="2" maxlength="4000" placeholder="What’s wrong, or what worked? (optional)">${esc(result.comment || '')}</textarea><span class="hint" data-review-status="${esc(c.id)}" role="status"></span></section>`;
    }).join('')}<label class="review-notes">General notes<textarea id="review-general-notes" rows="3" maxlength="20000" placeholder="Feedback about this take…">${esc(job.notes || '')}</textarea></label><span id="review-notes-status" class="hint" role="status"></span>`;
    const status = id => [...panel.querySelectorAll('[data-review-status]')].find(el => el.dataset.reviewStatus === id);
    panel.querySelectorAll('[data-review-value]').forEach(el => el.onchange = () => {
      const c = criteria.find(c => c.id === el.dataset.reviewValue), value = el.value === '' ? null : c.type === 'score' && el.value !== 'uncertain' ? Number(el.value) : el.value;
      save(job, c.id, { value }, status(c.id));
    });
    panel.querySelectorAll('[data-review-comment]').forEach(el => { el.oninput = () => save(job, el.dataset.reviewComment, { comment: el.value }, status(el.dataset.reviewComment)); el.onblur = flush; });
    $('review-general-notes').oninput = e => save(job, null, { notes: e.target.value }, $('review-notes-status'));
    $('review-general-notes').onblur = flush;
  }
  function readEditor() {
    return [...$('review-criteria-editor').querySelectorAll('[data-criterion]')].map(row => ({ id: row.dataset.criterion, ...Object.fromEntries([...row.querySelectorAll('[data-field]')].map(el => [el.dataset.field, el.value])) }));
  }
  function editor(criteria) {
    $('review-criteria-editor').innerHTML = criteria.map((c,i) => `<section class="criterion-editor" data-criterion="${esc(c.id)}"><div class="review-item-heading"><label>Criterion<input data-field="name" maxlength="160" value="${esc(c.name)}" placeholder="Correct note"></label><label>Type<select data-field="type"><option value="binary" ${c.type === 'binary' ? 'selected' : ''}>Pass / Fail</option><option value="score" ${c.type === 'score' ? 'selected' : ''}>Score 1–5</option></select></label><button type="button" data-move="${i}" data-direction="-1" aria-label="Move criterion up" ${i ? '' : 'disabled'}>↑</button><button type="button" data-move="${i}" data-direction="1" aria-label="Move criterion down" ${i === criteria.length-1 ? 'disabled' : ''}>↓</button><button type="button" data-remove="${i}" aria-label="Remove criterion">×</button></div><label>Expected value (optional)<input data-field="expected" maxlength="2000" value="${esc(c.expected)}" placeholder="{note}"></label><label>Guidance / score endpoints (optional)<input data-field="guidance" maxlength="2000" value="${esc(c.guidance)}" placeholder="For scores: 1 = poor; 5 = excellent"></label></section>`).join('') || '<p class="hint">Add a criterion, or start with the singer checklist.</p>';
  }
  async function editChecklist() {
    flush(); owner = context().project.id; currentJobId = context().jobId;
    $('apply-current-checklist').disabled = !context().project.jobs.some(j => j.id === currentJobId);
    const saved = await api(`/api/projects/${owner}/review-checklist`);
    if (context().project?.id !== owner) return;
    checklist = saved.criteria;
    $('checklist-title').textContent = `${context().project.name} · generation checklist`;
    $('checklist-error').textContent = ''; editor(checklist);
    $('review-checklist-dialog').showModal();
  }
  async function openApply(currentOnly = false) {
    if (context().project?.id !== owner) throw new Error('The project changed. Reopen the checklist.');
    if (JSON.stringify(validateCriteria(readEditor())) !== JSON.stringify(checklist)) throw new Error('Save the checklist before previewing its application.');
    if (currentOnly && !currentJobId) throw new Error('Select a generation first.');
    applyScope = currentOnly ? { jobId: currentJobId } : {};
    preview = await api(`/api/projects/${owner}/review-checklists`, 'POST', applyScope);
    $('checklist-apply-title').textContent = currentOnly ? 'Apply checklist to current generation' : 'Apply checklist to existing generations';
    $('checklist-apply-info').textContent = `${preview.items.length} ${currentOnly ? 'selected generation will' : 'takes will'} receive missing criteria from the project checklist. Existing criteria and results stay unchanged. Expected values resolve separately for each take.`;
    $('checklist-apply-list').innerHTML = preview.items.map(item => `<li><strong>${esc(item.title || 'Untitled take')}</strong><ul>${item.added.map(c => `<li>${esc(c.name)}${c.expected ? ` — ${esc(c.expected)}` : ''}</li>`).join('')}</ul></li>`).join('');
    $('checklist-apply-error').textContent = ''; $('checklist-apply-confirm').disabled = !preview.items.length; $('checklist-apply-dialog').showModal();
  }
  function setup() {
    $('add-review-criterion').onclick = () => editor([...readEditor(), { id: crypto.randomUUID(), name: '', type: 'binary', expected: '', guidance: '' }]);
    $('singer-review-criteria').onclick = () => {
      const defaults = [['Correct assigned note','binary','{note}','Match the assigned pitch throughout.'],['Sings “ahh” /ɑː/','binary','Open vowel /ɑː/, as in father',''],['Opening timing matches','binary','',''],['Closing timing matches','binary','',''],['Vocal quality','score','','1 = unusable; 5 = natural and convincing'],['Visual quality','score','','1 = unusable; 5 = natural and consistent']];
      editor([...readEditor(), ...defaults.map(([name,type,expected,guidance]) => ({id:crypto.randomUUID(),name,type,expected,guidance}))]);
    };
    $('review-criteria-editor').onclick = e => {
      const move = e.target.closest('[data-move]'), remove = e.target.closest('[data-remove]');
      if (move) { const criteria = readEditor(), index = Number(move.dataset.move), [item] = criteria.splice(index, 1); criteria.splice(index + Number(move.dataset.direction), 0, item); editor(criteria); }
      if (remove) { const criteria = readEditor(); criteria.splice(Number(remove.dataset.remove), 1); editor(criteria); }
    };
    $('save-review-checklist').onclick = async e => {
      e.target.disabled = true;
      try {
        const criteria = validateCriteria(readEditor());
        if (context().project?.id !== owner) throw new Error('The project changed. Reopen the checklist.');
        const saved = await api(`/api/projects/${owner}/review-checklist`, 'PATCH', { criteria });
        checklist = saved.criteria;
        $('checklist-error').textContent = 'Saved for future generations. Use Apply checklist to add missing criteria to existing takes.';
        toast('Generation checklist saved.');
      } catch(error) { $('checklist-error').textContent = error.message; }
      finally { e.target.disabled = false; }
    };
    $('apply-current-checklist').onclick = () => openApply(true).catch(e => $('checklist-error').textContent = e.message);
    $('apply-review-checklist').onclick = () => openApply().catch(e => $('checklist-error').textContent = e.message);
    $('checklist-apply-confirm').onclick = async e => {
      e.target.disabled = true;
      try {
        const result = await api(`/api/projects/${owner}/review-checklists`, 'POST', { ...applyScope, dryRun: false, previewToken: preview.previewToken });
        await refresh(owner); $('checklist-apply-dialog').close(); toast(`Checklist added to ${result.applied} takes.`);
      } catch(error) { $('checklist-apply-error').textContent = error.message; }
      finally { e.target.disabled = false; }
    };
  }
  return { setup, render, editChecklist, flush };
}
