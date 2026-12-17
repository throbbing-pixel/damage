import { takeAttempt, generationErrorMessage } from './generations.mjs';
import { mountPitchWaveform } from './pitch-waveform.mjs';
import { pitchDefaults } from './pitch-settings.mjs';
import { criteriaFor, reviewSummary, validateCriteria, effectiveReview, generationNotes, reviewDigest } from './reviews.mjs';
const $ = id => document.getElementById(id);
const thumb = down => `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path${down ? ' transform="rotate(180 12 12)"' : ''} d="M7 10v11H3V10h4Zm0 0 5-8c2 0 3 2 2 5l-1 3h6a2 2 0 0 1 2 2l-2 9H7"/></svg>`;
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export function createReviewUI({ context, api, refresh, toast, changed, updatesPaused = () => false, backgroundRefresh = refresh }) {
  let shown = '', checklist = [], owner, preview, applyScope = {}, currentJobId, queue = Promise.resolve(), availableTools = [];
  let waveforms;
  const timers = new Map(), revisions = new Map();
  function save(job, criterionId, patch, status) {
    const projectId = context().project.id, key = `${projectId}:${job.id}:${criterionId || (Object.hasOwn(patch, 'overallReview') ? 'overall' : 'notes')}`;
    const revision = (revisions.get(key) || 0) + 1; revisions.set(key, revision);
    if (criterionId) { job.reviews ||= {}; job.reviews[criterionId] = { comment: '', ...job.reviews[criterionId], ...patch }; }
    else Object.assign(job, patch);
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
            if (current) { if (criterionId) { current.reviews ||= {}; current.reviews[criterionId] = saved.reviews[criterionId]; current.overallReview = saved.overallReview; current.overallReviewSource = saved.overallReviewSource; current.overallReviewReason = saved.overallReviewReason; } else { for (const field of Object.keys(patch)) current[field] = saved[field]; if (Object.hasOwn(patch, 'overallReview')) { current.overallReviewSource = saved.overallReviewSource; current.overallReviewReason = saved.overallReviewReason; } } }
            status.textContent = 'Saved'; changed();
          }
        } catch (error) { status.textContent = 'Not saved: ' + error.message; toast(error.message, true); }
      });
    };
    // Send result choices immediately. Comments/notes save on pause or blur.
    if (Object.hasOwn(patch, 'value') || Object.hasOwn(patch, 'overallReview')) send();
    else timers.set(key, { timer: setTimeout(send, 400), send, patch });
  }
  function flush() { for (const pending of [...timers.values()]) { clearTimeout(pending.timer); pending.send(); } }
  function render(job) {
    const panel = $('generation-review');
    const error = generationErrorMessage(job), failures = job ? reviewDigest(job).fail : [];
    const reason = failures.join(' · ') || (job?.overallReview === 'fail' ? job.overallReviewReason || 'Marked failed overall' : '');
    $('generation-review-heading').textContent = error ? 'Generation error' : 'Review this take';
    $('edit-project-checklist').hidden = Boolean(error);
    $('generation-review-failure').hidden = Boolean(error) || !reason || job?.overallReview === 'pass';
    $('generation-review-failure').innerHTML = reason ? `<strong>Failed:</strong> ${esc(reason)}` : '';
    if (error) { waveforms?.abort(); shown = job.id; panel.innerHTML = `<div class="generation-error-message"><p>${esc(error)}</p>${job.errorCode ? `<p class="hint">Code: ${esc(job.errorCode)}</p>` : ''}</div>`; return; }

    if (shown === job?.id && panel.contains(document.activeElement) && document.activeElement.matches('textarea,input,select')) { const summary = panel.querySelector('.review-summary'); if (summary && job) summary.textContent = reviewSummary(job); const approval = panel.querySelector('#approve-take'); if (approval) { approval.setAttribute('aria-pressed',String(job.overallReview === 'pass')); approval.textContent = job.overallReview === 'pass' ? '✓ Approved' : 'Approve this take'; } const digest = panel.querySelector('.review-digest'); if (digest) { const groups = reviewDigest(job); digest.innerHTML = [['pass','Passed'],['scores','Scores'],['pending','Needs review']].filter(([key]) => groups[key].length).map(([key,label]) => `<p data-result="${key}"><strong>${label}:</strong> ${esc(groups[key].join(' · '))}</p>`).join(''); } return; }
    waveforms?.abort();
    shown = job?.id;
    if (!job) { panel.innerHTML = '<p class="hint">Select a take to review it.</p>'; return; }
    const criteria = criteriaFor(job), digest = reviewDigest(job);
    const allJobs = context().project.jobs;
    const ancestry = []; let ancestor = job; const seen = new Set();
    while (ancestor && !seen.has(ancestor.id)) { seen.add(ancestor.id); ancestry.unshift(ancestor); ancestor = allJobs.find(j => j.id === ancestor.retryOfJobId); }
    const historyHtml = ancestry.length > 1 ? `<details class="review-attempt-history"><summary>Attempt history (${takeAttempt(job, allJobs)} runs)</summary>${ancestry.map(attempt => `<p><strong>Attempt ${takeAttempt(attempt, allJobs)} · ${esc(attempt.status)}${attempt.overallReview ? ` · review ${esc(attempt.overallReview)}` : ''}</strong><br>${esc([attempt.retryReason, ...reviewDigest(attempt).fail, attempt.notes, attempt.error].filter(Boolean).join(' · ') || 'No failure reason recorded.')}</p>`).join('')}</details>` : '';
    const digestHtml = `<div class="review-digest" aria-label="Review summary">${[['pass','Passed'],['scores','Scores'],['pending','Needs review']].filter(([key]) => digest[key].length).map(([key,label]) => `<p data-result="${key}"><strong>${label}:</strong> ${esc(digest[key].join(' · '))}</p>`).join('')}</div>`;
    panel.innerHTML = `<div class="review-item-heading overall-review"><button type="button" id="approve-take" class="approve-take" aria-pressed="${job.overallReview === 'pass'}" data-hint="${job.overallReview === 'pass' ? 'Remove approval from this take' : 'Approve this take and turn its review status green'}">${job.overallReview === 'pass' ? '✓ Approved' : 'Approve this take'}</button></div><span id="review-overall-status" class="hint" role="status"></span><p class="review-summary">${esc(reviewSummary(job))}</p>${criteria.length ? '' : '<p class="hint">No checklist yet. Use Checklist above to define project criteria and apply them to existing takes.</p>'}${criteria.map(c => {
      const result = effectiveReview(job,c.id), value = result.value;
      const evaluator = context().project.reviewCriteria?.find(p => p.id === c.id)?.evaluator || c.evaluator;
      const run = job.pitchAnalyses?.find(r => r.criterionId === c.id && r.assetId === job.assetId);
      const pending = ['queued','running'].includes(run?.status);
      const chart = run && (!run.evaluator || run.evaluator === 'pitch') && ['pass','fail','inconclusive'].includes(run.status)
        ? `<div class="pitch-waveform" data-pitch-waveform="${esc(run.id)}">Loading waveform…</div>` : '';
      const analysis = evaluator ? `<div class="pitch-result"><button type="button" data-run-pitch="${esc(c.id)}" data-tool="${esc(evaluator.id)}" ${pending || !job.assetId ? 'disabled' : ''}>${pending ? '<i class="generation-spinner" aria-hidden="true"></i>Checking…' : evaluator.id === 'pitch' ? 'Check pitch' : 'Run check'}</button>${run && ['pass','fail','inconclusive'].includes(run.status) ? `<details><summary data-pitch-report="${esc(run.id)}">Analysis report</summary><pre class="pitch-report">Open to load report</pre></details>` : ''}</div>` : '';
      return `<section class="review-item"><div class="review-item-heading"><strong title="${esc([c.name,c.expected,c.guidance].filter(Boolean).join(' — '))}">${esc(c.name)}</strong>${c.type === 'binary' ? `<div class="review-thumbs" role="group" aria-label="Result for ${esc(c.name)}">${[['pass',false],['fail',true]].map(([choice,down])=>`<button type="button" class="review-thumb" data-criterion-choice="${esc(c.id)}" data-result="${choice}" aria-pressed="${value === choice}" aria-label="${choice === 'pass' ? 'Pass' : 'Fail'}: ${esc(c.name)}" data-hint="${choice === 'pass' ? 'Pass' : 'Fail'}${result.defaulted ? ' (default)' : result.automated ? ' (automatic result; click to override)' : ''}">${thumb(down)}</button>`).join('')}</div>` : `<div class="review-score" role="group" aria-label="Rating for ${esc(c.name)}">${[1,2,3,4,5].map(score=>`<button type="button" class="review-score-button" data-review-score="${esc(c.id)}" data-score="${score}" data-filled="${typeof value === 'number' && value >= score}" aria-pressed="${value === score}" aria-label="${score}/5: ${esc(c.name)}" data-hint="${score}/5${c.guidance ? ' — ' + esc(c.guidance) : ''}"><span aria-hidden="true"></span></button>`).join('')}<small class="review-score-label" aria-hidden="true">${typeof value === 'number' ? value + '/5' : value === 'uncertain' ? '?' : '—'}</small></div>`}</div>${chart}${analysis}${(job.pitchAnalyses || []).filter(r => r.criterionId === c.id && r.id !== run?.id).length ? `<details class="pitch-history"><summary>Previous pitch checks</summary>${(job.pitchAnalyses || []).filter(r => r.criterionId === c.id && r.id !== run?.id).map(r => `<details><summary ${['pass','fail','inconclusive'].includes(r.status) ? `data-pitch-report="${esc(r.id)}"` : ''}>${esc(r.createdAt)} / ${esc(r.status)}</summary><pre class="pitch-report">${esc(r.error || 'Open to load report')}</pre></details>`).join('')}</details>` : ''}<span class="hint" data-review-status="${esc(c.id)}" role="status"></span></section>`;
    }).join('')}${digestHtml}<label class="review-notes">Notes<textarea id="review-general-notes" rows="3" maxlength="20000" placeholder="Feedback about this take…">${esc(job.notes || '')}</textarea></label>${generationNotes(job).length ? `<div class="automated-review-notes"><strong>Analysis &amp; previous review notes</strong><pre>${esc(generationNotes(job).join('\n\n'))}</pre></div>` : ''}${historyHtml}<span id="review-notes-status" class="hint" role="status"></span>`;
    const video = $('generation-video').querySelector('video');
    if (video) {
      waveforms = new AbortController();
      const base = `/api/projects/${context().project.id}/jobs/${job.id}`;
      panel.querySelectorAll('[data-pitch-waveform]').forEach(root => {
        const run = job.pitchAnalyses.find(r => r.id === root.dataset.pitchWaveform);
        mountPitchWaveform(root, video, api, base, run, waveforms.signal);
      });
    }
    panel.querySelectorAll('[data-run-pitch]').forEach(button => button.onclick = async () => {
      const ownerId = context().project.id; button.disabled = true;
      try { await api(`/api/projects/${ownerId}/jobs/${job.id}/${button.dataset.tool === 'pitch' ? 'analyze-pitch' : 'analyze-tool'}`, 'POST', {criterionId:button.dataset.runPitch}); await refresh(ownerId); }
      catch(error) { toast(error.message,true); button.disabled = false; }
    });
    panel.querySelectorAll('[data-pitch-report]').forEach(summary => summary.parentElement.ontoggle = async () => {
      if (!summary.parentElement.open) return;
      try { const report = await api(`/api/projects/${context().project.id}/jobs/${job.id}/pitch-analyses/${summary.dataset.pitchReport}`); summary.parentElement.querySelector('pre').textContent = JSON.stringify(report,null,2); }
      catch(error) { summary.parentElement.querySelector('pre').textContent = error.message; }
    });
    const status = id => [...panel.querySelectorAll('[data-review-status]')].find(el => el.dataset.reviewStatus === id);
    panel.querySelectorAll('[data-review-score]').forEach(button => button.onclick = () => {
      const id = button.dataset.reviewScore, score = Number(button.dataset.score), value = effectiveReview(job,id).value === score ? null : score;
      for (const other of button.parentElement.querySelectorAll('[data-score]')) {
        other.setAttribute('aria-pressed',String(Number(other.dataset.score) === value));
        other.dataset.filled = String(typeof value === 'number' && value >= Number(other.dataset.score));
      }
      button.parentElement.querySelector('.review-score-label').textContent = value === null ? '—' : value + '/5';
      save(job,id,{value},status(id));
    });
    panel.querySelectorAll('[data-criterion-choice]').forEach(button => button.onclick = () => {
      const id = button.dataset.criterionChoice, value = effectiveReview(job,id).value === button.dataset.result ? null : button.dataset.result;
      for (const other of button.parentElement.querySelectorAll('[data-result]')) other.setAttribute('aria-pressed',String(other.dataset.result === value));
      save(job,id,{value},status(id));
    });
    $('approve-take').disabled = job.status !== 'succeeded' || !job.assetId;
    $('approve-take').onclick = () => save(job,null,{overallReview:job.overallReview === 'pass' ? null : 'pass'},$('review-overall-status'));
    $('review-general-notes').oninput = e => save(job, null, { notes: e.target.value }, $('review-notes-status'));
    $('review-general-notes').onblur = flush;
  }
  function readEditor() {
    return [...$('review-criteria-editor').querySelectorAll('[data-criterion]')].map(row => {
      const criterion = { ...(row.dataset.octaveOf?{octaveOf:row.dataset.octaveOf}:{}), ...(row.dataset.pitchMetric?{pitchMetric:row.dataset.pitchMetric}:{}), id:row.dataset.criterion, ...Object.fromEntries([...row.querySelectorAll('[data-field]')].map(el=>[el.dataset.field,el.value])) };
      const chosen = row.querySelector('[data-evaluator]').value;
      if (chosen && chosen !== 'pitch') criterion.evaluator = {id:chosen,version:availableTools.find(t=>t.id===chosen)?.version || '1',automatic:row.querySelector('[data-tool-automatic]')?.checked || false,settings:JSON.parse(row.querySelector('[data-tool-inputs]')?.value || '{}')};
      if (criterion.type !== 'binary' || !criterion.defaultValue) delete criterion.defaultValue;
      criterion.failOverallOnFail = criterion.type === 'binary' && row.querySelector('[data-fail-overall]').checked;
      if (row.querySelector('[data-evaluator]').value === 'pitch') criterion.evaluator = { ...pitchDefaults, ...Object.fromEntries([...row.querySelectorAll('[data-pitch-setting]')].map(el => [el.dataset.pitchSetting, el.type === 'checkbox' ? el.checked : el.type === 'number' ? Number(el.value) : el.value])) };
      if(criterion.type!=='binary'){delete criterion.octaveOf;delete criterion.pitchMetric;}
      if(!criterion.evaluator || criterion.evaluator.id !== 'pitch')delete criterion.pitchMetric;
      return criterion;
    });
  }
  function pitchEditor(c) {
    if(c.octaveOf)return '<p class="hint">Updated automatically by the linked Note / Check pitch analysis. Manual ratings override the automatic result.</p><select data-evaluator hidden><option value="">From pitch analysis</option></select>';
    const options = availableTools.filter(t=>t.id!=='pitch').map(t=>`<option value="${esc(t.id)}" ${c.evaluator?.id===t.id?'selected':''}>${esc(t.name)}${t.enabled===false?' (disabled)':''}</option>`).join('');
    if(c.evaluator && c.evaluator.id !== 'pitch') return `<label>Check<select data-evaluator><option value="">Manual</option><option value="pitch">Pitch analysis</option>${options}</select></label><label>Tool inputs (JSON; values can use {variables})<textarea data-tool-inputs rows="4">${esc(JSON.stringify(c.evaluator.settings||{},null,2))}</textarea></label><label class="template-next-toggle"><input type="checkbox" data-tool-automatic ${c.evaluator.automatic?'checked':''}>Run automatically for new generations</label>`;
    const e={...pitchDefaults,...c.evaluator};
    return `<label>Check<select data-evaluator><option value="">Manual</option><option value="pitch" ${c.evaluator?.id === 'pitch' ? 'selected' : ''}>Pitch analysis</option>${options}</select></label>${c.evaluator ? `<div class="pitch-settings"><label>Target note<input data-pitch-setting="targetNote" value="${esc(e.targetNote)}" placeholder="{note}"></label>${[['start','Start (seconds)'],['end','End (seconds)'],['toleranceCents','Tolerance (cents)'],['minimumMatchPercent','Required match (%)'],['minimumVoicedPercent','Minimum voiced coverage (%)']].map(([key,label])=>`<label>${label}<input type="number" step="any" data-pitch-setting="${key}" value="${e[key]}"></label>`).join('')}<label class="template-next-toggle"><input type="checkbox" data-pitch-setting="automatic" ${e.automatic ? 'checked' : ''}>Run automatically for new generations</label></div>` : ''}`;
  }
  function editor(criteria) {
    $('review-criteria-editor').innerHTML = criteria.map((c,i) => `<section class="criterion-editor" data-criterion="${esc(c.id)}" data-octave-of="${esc(c.octaveOf || '')}" data-pitch-metric="${esc(c.pitchMetric || '')}"><div class="review-item-heading"><label>Criterion<input data-field="name" maxlength="160" value="${esc(c.name)}" placeholder="Correct note"></label><label>Type<select data-field="type"><option value="binary" ${c.type === 'binary' ? 'selected' : ''}>Pass / Fail</option><option value="score" ${c.type === 'score' ? 'selected' : ''}>Score 1–5</option></select></label><label>Default result<select data-field="defaultValue" ${c.type !== 'binary' ? 'disabled' : ''}><option value="">Unreviewed</option><option value="pass" ${c.defaultValue === 'pass' ? 'selected' : ''}>Pass</option><option value="fail" ${c.defaultValue === 'fail' ? 'selected' : ''}>Fail</option></select></label><button type="button" data-move="${i}" data-direction="-1" aria-label="Move criterion up" ${i ? '' : 'disabled'}>↑</button><button type="button" data-move="${i}" data-direction="1" aria-label="Move criterion down" ${i === criteria.length-1 ? 'disabled' : ''}>↓</button><button type="button" data-remove="${i}" aria-label="Remove criterion">×</button></div><label>Expected value (optional)<input data-field="expected" maxlength="2000" value="${esc(c.expected)}" placeholder="{note}"></label><label>Guidance / score endpoints (optional)<input data-field="guidance" maxlength="2000" value="${esc(c.guidance)}" placeholder="For scores: 1 = poor; 5 = excellent"></label><label class="template-next-toggle"><input type="checkbox" data-fail-overall ${c.failOverallOnFail ? 'checked' : ''} ${c.type !== 'binary' ? 'disabled' : ''}>Automatically fail overall review when this item fails</label>${pitchEditor(c)}</section>`).join('') || '<p class="hint">Add a criterion, or start with the singer checklist.</p>';
  }
  async function editChecklist() {
    flush(); owner = context().project.id; currentJobId = context().jobId;
    $('apply-current-checklist').disabled = !context().project.jobs.some(j => j.id === currentJobId);
    const saved = await api(`/api/projects/${owner}/review-checklist`);
    const setup = await api('/api/evaluators'); availableTools = setup.evaluators;
    $('pitch-setup-status').textContent = setup.evaluators[0].setup.ready ? 'Pitch analysis ready: Python, NumPy and FFmpeg' : setup.evaluators[0].setup.error;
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
    let refreshingAnalysis = false, lastAutoPoll = 0;
    setInterval(async () => {
      if (updatesPaused()) return;
      const project = context().project;
      const pending = project?.jobs.some(j => (j.pitchAnalyses || []).some(r => ['queued','running'].includes(r.status)));
      const automatic = project?.reviewCriteria?.some(c => c.evaluator?.automatic) && Date.now() - lastAutoPoll >= 5000;
      if (refreshingAnalysis || !project || (!pending && !automatic)) return;
      lastAutoPoll = Date.now();
      refreshingAnalysis = true; try { await backgroundRefresh(project.id); } catch(error) { toast(error.message,true); } finally { refreshingAnalysis = false; }
    },2000);
    $('add-review-criterion').onclick = () => editor([...readEditor(), { id: crypto.randomUUID(), name: '', type: 'binary', expected: '', guidance: '' }]);
    $('singer-review-criteria').onclick = () => {
      const defaults = [['Correct assigned note','binary','{note}','Match the assigned pitch throughout.'],['Sings “ahh” /ɑː/','binary','Open vowel /ɑː/, as in father',''],['Opening timing matches','binary','',''],['Closing timing matches','binary','',''],['Vocal quality','score','','1 = unusable; 5 = natural and convincing'],['Visual quality','score','','1 = unusable; 5 = natural and consistent']];
      editor([...readEditor(), ...defaults.map(([name,type,expected,guidance]) => ({id:crypto.randomUUID(),name,type,expected,guidance}))]);
    };
    $('review-criteria-editor').onchange = e => {
      if (e.target.matches('[data-field="type"]')) { const criteria = readEditor(); for (const c of criteria) if (c.type === 'score') delete c.evaluator; editor(criteria); return; }
      if (!e.target.matches('[data-evaluator]')) return;
      const criteria = readEditor();
      const index = [...$('review-criteria-editor').querySelectorAll('[data-criterion]')].indexOf(e.target.closest('[data-criterion]'));
      if (e.target.value === 'pitch') { criteria[index].type = 'binary'; criteria[index].evaluator = {...pitchDefaults}; }
      else if (e.target.value) {const tool=availableTools.find(t=>t.id===e.target.value);criteria[index].type='binary';criteria[index].evaluator={id:tool.id,version:tool.version,automatic:false,settings:tool.defaults?.settings||{}};}
      editor(criteria);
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
