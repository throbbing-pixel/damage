import { attemptCost, totals, usd } from './costs.mjs';
import { pitchLeaderboard, checklistOutcome, leaderboardCriteria, leaderboardScope } from './pitch-leaderboard.mjs';
import { generationPrompt, promptTakeRevisions } from './generations.mjs';
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const $=id=>document.getElementById(id);

const label = g => g.version ? `v${g.version} · Variant ${g.variant}` : `Variant ${g.variant}`;
const count = (n, noun) => `${n} ${noun}${n === 1 ? '' : 's'}`;
const scoreText = g => g.score === null ? 'Pending' : Number(g.score.toFixed(1)).toString();
const bar = (value, max) => max && value !== null
  ? `<progress aria-hidden="true" value="${value}" max="${max}"></progress>`
  : '<span class="leaderboard-no-data" aria-hidden="true"></span>';

function passCost(jobs, passes, compact = false) {
  const t = totals(jobs);
  if (t.unknown) return t.unknown+' unpriced';
  const mark = t.estimateCount ? '≈' : '';
  const each = passes ? mark + usd(t.per(passes)) + ' / pass' : 'No passing takes';
  if (compact) return passes ? each : mark + usd(t.known) + ' total';
  return mark + usd(t.known) + ' across all requests · ' + (passes ? count(passes,'passing take') + ' · ' + each : each);
}
const groupPasses = g => g.singers.reduce((n,s)=>n+s.passes,0);

export function rankingRows(groups) {
  const multipleTemplates = new Set(groups.map(g => g.name)).size > 1;
  return groups.map((g, i) => {
    const heading = i && g.provisional === groups[i-1].provisional ? '' :
      `<h4>${g.provisional ? 'Provisional' : 'Complete'}</h4>`;
    return `${heading}<button type="button" data-leaderboard-group="${i}" aria-pressed="false" aria-controls="leaderboard-inspection">
      <span class="leaderboard-position">${g.score === null ? '–' : i+1}</span>
      <span class="leaderboard-name">${esc(label(g))}${multipleTemplates ? `<small>${esc(g.name)}</small>` : ''}<small>${passCost(g.jobs,groupPasses(g),true)}</small></span>
      ${bar(g.score, 100)}
      <strong class="${g.score === null ? 'pending' : ''}">${scoreText(g)}</strong>
      <span class="leaderboard-tested">${g.tested}/${g.total}</span>
    </button>`;
  }).join('');
}

export function variantSummary(g) {
  const metric = (title, value, total) => `<div class="leaderboard-metric">
    <span>${title}</span>${bar(value, total)}<strong>${total ? value + '/' + total : '—'}</strong>
  </div>`;
  return `<div class="leaderboard-identity">
    <div><div class="leaderboard-status">${esc(label(g))} · ${g.provisional ? 'Provisional' : 'Complete'}</div>
    <h3 id="leaderboard-version-title">${esc(g.name)}</h3></div>
    <strong class="leaderboard-score">${scoreText(g)}${g.score === null ? '' : '<small> / 100</small>'}</strong>
  </div>
  <div class="leaderboard-sample">${g.scored} of ${count(g.total,'prompt')} scored · ${count(g.jobs.length,'request')} · ${count(g.errors,'error')}</div>
  <div class="leaderboard-cost">${passCost(g.jobs,groupPasses(g))}</div>
  ${metric('Passed on first take', g.firstTry, g.scored)}
  ${metric('Passed within 3 takes', g.withinThree, g.scored)}
  ${metric('Eventually passed', g.eventual, g.tested)}`;
}

function variableSets(s) {
  const ordered = [...s.variableSets].sort((a,b) =>
    Number(b.takes.some(t=>t.id===s.primaryTakeId)) - Number(a.takes.some(t=>t.id===s.primaryTakeId)));
  return ordered.map((set,i) => {
    const title = i ? 'Other recorded variables' : s.successAttempt ? 'First passing take' : 'Latest take';
    const id = i ? set.takes[0].id : s.primaryTakeId;
    return `<div class="leaderboard-variable-set">
      <div class="leaderboard-variable-heading"><span>${title} · ${count(set.takes.length,'take')}</span>
      <button type="button" data-leaderboard-take="${esc(id)}">Inspect compiled prompt →</button></div>
      ${set.variables.length ? `<dl>${set.variables.map(v=>`<div><dt>{${esc(v.name)}}</dt><dd>${esc(v.value || '—')}</dd></div>`).join('')}</dl>` : '<p class="hint">No recorded variables.</p>'}
    </div>`;
  }).join('');
}

export function promptResults(g) {
  return `<div class="leaderboard-results-heading"><span>Prompt</span><span>First pass</span><span>Pass</span><span>Fail</span><span>Pending</span><span>Errors</span></div>` +
    g.singers.map(s=>`<details class="leaderboard-result">
      <summary><span>${esc(s.name)}</span><span class="${s.successAttempt ? 'passed' : ''}">${s.successAttempt ? 'Take '+s.successAttempt : '—'}</span>
      <span class="${s.passes ? 'passed' : ''}">${s.passes}</span><span class="${s.failures ? 'failed' : ''}">${s.failures}</span>
      <span>${s.pendingCount}</span><span class="${s.errors ? 'errors' : ''}">${s.errors}</span></summary>
      ${s.failuresBeforeSuccess === null ? '' : `<p class="hint">${count(s.failuresBeforeSuccess,'failure')} before first pass</p>`}
      <div class="leaderboard-cost">${passCost(s.takes,s.passes)}</div>
      ${variableSets(s)}
    </details>`).join('');
}

export function setupPitchLeaderboard(getProject, getPromptId = () => null) {
  let groups=[],selected=0,revisions=new Map(), selections=[], criteria=[];
  function showPanel(id) {
    for (const button of document.querySelectorAll('.leaderboard-switch button')) {
      const panel = $(button.getAttribute('aria-controls'));
      button.setAttribute('aria-pressed',String(panel.id===id));
      panel.hidden = panel.id!==id;
    }
    $('leaderboard-inspection').scrollTop = 0;
  }
  for (const button of document.querySelectorAll('.leaderboard-switch button')) {
    button.onclick = () => showPanel(button.getAttribute('aria-controls'));
  }
  function inspectTake(id) {
    const job=groups[selected]?.jobs.find(j=>j.id===id); if(!job)return;
    const prompt=generationPrompt(job.draft), vars=job.draft.variables || [];
    $('leaderboard-take-info').textContent=`${revisions.get(job.id)?.label || 'No template version'} · ${job.draft.provider || 'modelark'} · ${job.draft.model} · ${job.draft.duration}s · ${job.draft.resolution} · ${job.draft.ratio} · Selected checks: ${checklistOutcome(job,selections)}`;
    const cost=attemptCost(job,getProject());
    $('leaderboard-take-info').textContent+=' · '+cost.source+' '+usd(cost.value);
    $('leaderboard-variables').innerHTML=vars.length?`<dl>${vars.map(v=>`<div><dt>{${esc(v.name)}}</dt><dd>${esc(v.value || v.defaultValue || '—')}</dd></div>`).join('')}</dl>`:'<p class="hint">No recorded variables.</p>';
    $('leaderboard-prompt-source').textContent=prompt.exact?'Exact recorded text sent to the provider.':'Reconstructed from the recorded snapshot; exact provider text was not saved for this older take.';
    $('leaderboard-compiled-prompt').textContent=prompt.text;
  }
  function inspectGroup(index) {
    selected=index;const g=groups[index];if(!g)return;
    document.querySelectorAll('[data-leaderboard-group]').forEach(b=>b.setAttribute('aria-pressed',String(Number(b.dataset.leaderboardGroup)===index)));
    $('leaderboard-overview').innerHTML = variantSummary(g);
    $('leaderboard-singers').innerHTML = promptResults(g);
    showPanel('leaderboard-singers');
    $('leaderboard-take').innerHTML=[...g.jobs].reverse().map(j=>{
      const singer=g.singers.find(s=>s.takes.some(t=>t.id===j.id));
      const note=j.draft.variables?.find(v=>v.name==='note');
      return `<option value="${esc(j.id)}">${esc(singer?.name || j.draft.title)} · ${esc(note?.value || note?.defaultValue || '')} · ${esc(revisions.get(j.id)?.label || '—')} · ${esc(new Date(j.createdAt).toLocaleString())}${j.sourceDraftJobId?' · final render':''}</option>`;
    }).join('');
    inspectTake($('leaderboard-take').value);
  }
  const storageKey=()=>`damage-leaderboard-checks:${getProject().id}`;
  function renderRanking() {
    const project = getProject(), previousKey = groups[selected]?.key;
    const allActive = $('leaderboard-all-active').checked;
    const scoped = leaderboardScope(project, {allActive, promptId:getPromptId()});
    groups = pitchLeaderboard(scoped, selections);
    revisions = promptTakeRevisions(project.jobs || []);
    $('leaderboard-project').textContent = project.name + ' · ' + (allActive
      ? count(scoped.prompts.length,'active prompt')
      : scoped.prompts[0]?.name || 'No active prompt selected');
    $('leaderboard-check-summary').textContent = selections.map(s=>{
      const c = criteria.find(c=>c.id===s.id);
      return c.type === 'score' ? c.name+' ≥ '+s.minScore : c.name;
    }).join(' + ') || (criteria.length ? 'Select checks to score' : 'No checks configured');
    $('leaderboard-selection-message').textContent = selections.length
      ? 'Every selected check must pass. Missing results stay pending. Checklist defaults and manual overrides apply.'
      : criteria.length ? 'Select at least one check to score the variants.' : '';
    $('leaderboard-context').textContent = groups.length
      ? count(groups.filter(g=>!g.provisional).length,'complete variant') + ' · ' + groups.filter(g=>g.provisional).length + ' provisional'
      : '';
    $('leaderboard-empty').hidden = !!groups.length;
    $('leaderboard-dashboard').hidden = !groups.length;
    if (!groups.length) {
      $('leaderboard-empty').textContent = 'No takes for the selected prompts yet.';
      return;
    }
    $('leaderboard-count').textContent = count(groups.length,'variant');
    $('leaderboard-ranking').innerHTML = rankingRows(groups);
    inspectGroup(Math.max(0,groups.findIndex(g=>g.key===previousKey)));
    $('leaderboard-ranking').scrollTop = 0;
    if ($('pitch-leaderboard-dialog').open) {
      $('leaderboard-ranking').querySelector('[aria-pressed="true"]').scrollIntoView({block:'nearest'});
    }
  }
  function open(state) {
    const project=getProject();if(!project)return;
    try { $('leaderboard-all-active').checked = localStorage.getItem(`damage-leaderboard-scope:${project.id}`) !== 'current'; } catch { $('leaderboard-all-active').checked = true; }
    if (state) $('leaderboard-all-active').checked = state.allActive;
    criteria=leaderboardCriteria(project);
    let saved;
    try { saved=JSON.parse(localStorage.getItem(storageKey())); } catch {}
    if (state) saved = state.checks;
    selections=Array.isArray(saved)?saved.filter(s=>criteria.some(c=>c.id===s.id)).map(s=>({id:s.id,minScore:Math.max(1,Math.min(5,Number(s.minScore)||4))})):criteria.filter(c=>c.evaluator||c.octaveOf).map(c=>({id:c.id,minScore:4}));
    if (!saved && !selections.length) selections=criteria.filter(c=>c.type==='binary').map(c=>({id:c.id,minScore:4}));
    $('leaderboard-criteria').innerHTML=criteria.length?criteria.map(c=>{
      const selected=selections.find(s=>s.id===c.id);
      return `<div class="leaderboard-check"><label><input type="checkbox" data-leaderboard-criterion="${esc(c.id)}" ${selected?'checked':''}>${esc(c.name)}</label>${c.type==='score'?`<label>Minimum score <select data-leaderboard-threshold="${esc(c.id)}" aria-label="Minimum passing score for ${esc(c.name)}">${[1,2,3,4,5].map(n=>`<option value="${n}" ${n===(selected?.minScore||4)?'selected':''}>${n}/5</option>`).join('')}</select></label>`:''}</div>`;
    }).join(''):'<p class="hint">No checklist items yet. Configure the generation checklist to add them.</p>';
    groups = [];
    $('leaderboard-filters').open = !selections.length;
    $('leaderboard-help').open = false;
    renderRanking();
    $('pitch-leaderboard-dialog').showModal();
    $('pitch-leaderboard-dialog').querySelector('.dialog-panel-body').scrollTop = 0;
  };
  $('open-pitch-leaderboard').onclick = () => open();
  $('leaderboard-all-active').onchange=()=>{
    try { localStorage.setItem(`damage-leaderboard-scope:${getProject().id}`,$('leaderboard-all-active').checked ? 'all-active' : 'current'); } catch {}
    renderRanking();
  };
  $('leaderboard-criteria').onchange=()=>{
    selections=[...$('leaderboard-criteria').querySelectorAll('[data-leaderboard-criterion]:checked')].map(el=>({id:el.dataset.leaderboardCriterion,minScore:Number([...$('leaderboard-criteria').querySelectorAll('[data-leaderboard-threshold]')].find(s=>s.dataset.leaderboardThreshold===el.dataset.leaderboardCriterion)?.value || 4)}));
    try {localStorage.setItem(storageKey(),JSON.stringify(selections));} catch {}
    renderRanking();
  };
  $('leaderboard-ranking').onclick=e=>{const button=e.target.closest('[data-leaderboard-group]');if(button)inspectGroup(Number(button.dataset.leaderboardGroup));};
  $('leaderboard-singers').onclick=e=>{const button=e.target.closest('[data-leaderboard-take]');if(button){showPanel('leaderboard-record');$('leaderboard-take').value=button.dataset.leaderboardTake;inspectTake(button.dataset.leaderboardTake);$('leaderboard-take').focus();}};
  $('leaderboard-take').onchange=()=>inspectTake($('leaderboard-take').value);
  return {
    snapshot() {
      if (!$('pitch-leaderboard-dialog').open) return null;
      return {
        allActive: $('leaderboard-all-active').checked, checks: structuredClone(selections),
        summary: $('leaderboard-check-summary').textContent,
        take: groups.length ? $('leaderboard-take').value : '',
        details: !$('leaderboard-record').hidden, filters: $('leaderboard-filters').open,
        help: $('leaderboard-help').open, scroll: $('leaderboard-inspection').scrollTop,
        ranking: $('leaderboard-ranking').scrollTop,
        results: groups.length ? $('leaderboard-overview').innerText.slice(0, 4000) : ''
      };
    },
    restore(state) {
      open(state);
      $('leaderboard-filters').open = state.filters;
      $('leaderboard-help').open = state.help;
      const index = groups.findIndex(g => g.jobs.some(j => j.id === state.take));
      if (index >= 0) {
        inspectGroup(index);
        $('leaderboard-take').value = state.take;
        inspectTake(state.take);
        if (state.details) showPanel('leaderboard-record');
        $('leaderboard-inspection').scrollTop = state.scroll;
        $('leaderboard-ranking').scrollTop = state.ranking;
      }
      return (!state.take || index >= 0) && selections.length === state.checks.length;
    }
  };
}
