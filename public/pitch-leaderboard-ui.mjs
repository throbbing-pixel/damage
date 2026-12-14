import { pitchLeaderboard, checklistOutcome, leaderboardCriteria, leaderboardScope } from './pitch-leaderboard.mjs';
import { generationPrompt, promptTakeRevisions } from './generations.mjs';
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const $=id=>document.getElementById(id);
export function setupPitchLeaderboard(getProject, getPromptId = () => null) {
  let groups=[],selected=0,revisions=new Map(), selections=[], criteria=[];
  const label=g=>`${g.version ? 'v'+g.version : 'Untemplated'} · variant ${g.variant}`;
  function inspectTake(id) {
    const job=groups[selected]?.jobs.find(j=>j.id===id); if(!job)return;
    const prompt=generationPrompt(job.draft), vars=job.draft.variables || [];
    $('leaderboard-take-info').textContent=`${revisions.get(job.id)?.label || 'No template version'} · ${job.draft.provider || 'modelark'} · ${job.draft.model} · ${job.draft.duration}s · ${job.draft.resolution} · ${job.draft.ratio} · Selected checks: ${checklistOutcome(job,selections)}`;
    $('leaderboard-variables').innerHTML=vars.length?`<dl>${vars.map(v=>`<div><dt>{${esc(v.name)}}</dt><dd>${esc(v.value || v.defaultValue || '—')}</dd></div>`).join('')}</dl>`:'<p class="hint">No recorded variables.</p>';
    $('leaderboard-prompt-source').textContent=prompt.exact?'Exact recorded text sent to the provider.':'Reconstructed from the recorded snapshot; exact provider text was not saved for this older take.';
    $('leaderboard-compiled-prompt').textContent=prompt.text;
  }
  function inspectGroup(index) {
    selected=index;const g=groups[index];if(!g)return;
    document.querySelectorAll('[data-leaderboard-group]').forEach(b=>b.setAttribute('aria-pressed',String(Number(b.dataset.leaderboardGroup)===index)));
    $('leaderboard-version-title').textContent=`${g.name} · ${label(g)}`;
    $('leaderboard-singers').innerHTML=`<table><thead><tr><th>Active prompt</th><th>First pass</th><th>Fails before pass</th><th>Total passes / fails</th><th>Pending / errors</th></tr></thead><tbody>${g.singers.map(s=>{
      const orderedSets=[...s.variableSets].sort((a,b)=>Number(b.takes.some(t=>t.id===s.primaryTakeId))-Number(a.takes.some(t=>t.id===s.primaryTakeId)));
      const sets=orderedSets.map((set,i)=>`<div class="leaderboard-variable-set"><p class="hint">${i===0?(s.successAttempt?'Variables from first passing take':'Variables from latest take'):'Other recorded variables'} · ${set.takes.length} take${set.takes.length===1?'':'s'}</p>${set.variables.length?`<dl>${set.variables.map(v=>`<div><dt>{${esc(v.name)}}</dt><dd>${esc(v.value || '—')}</dd></div>`).join('')}</dl>`:'<p class="hint">No recorded variables.</p>'}<button type="button" data-leaderboard-take="${esc(i===0?s.primaryTakeId:set.takes[0].id)}">Inspect compiled prompt</button></div>`);
      return `<tr><td><strong>${esc(s.name)}</strong></td><td>${s.successAttempt===1?'1st try':s.successAttempt?'Take '+s.successAttempt:'No pass yet'}</td><td>${s.failuresBeforeSuccess??'—'}</td><td>${s.passes} / ${s.failures}</td><td>${s.pendingCount} / ${s.errors}</td></tr><tr class="leaderboard-prompt-variables"><td colspan="5">${sets[0] || ''}${sets.length>1?`<details><summary>Other recorded variable sets (${sets.length-1})</summary>${sets.slice(1).join('')}</details>`:''}</td></tr>`;
    }).join('')}</tbody></table>`;
    $('leaderboard-take').innerHTML=[...g.jobs].reverse().map(j=>{
      const singer=g.singers.find(s=>s.takes.some(t=>t.id===j.id));
      const note=j.draft.variables?.find(v=>v.name==='note');
      return `<option value="${esc(j.id)}">${esc(singer?.name || j.draft.title)} · ${esc(note?.value || note?.defaultValue || '')} · ${esc(revisions.get(j.id)?.label || '—')} · ${esc(new Date(j.createdAt).toLocaleString())}${j.sourceDraftJobId?' · final render':''}</option>`;
    }).join('');
    inspectTake($('leaderboard-take').value);
  }
  const storageKey=()=>`damage-leaderboard-checks:${getProject().id}`;
  function renderRanking() {
    const project=getProject(), previousKey=groups[selected]?.key;
    const scoped = leaderboardScope(project,{allActive:$('leaderboard-all-active').checked,promptId:getPromptId()});
    groups=pitchLeaderboard(scoped,selections);revisions=promptTakeRevisions(project.jobs || []);
    $('leaderboard-project').textContent=`${project.name} · ${$('leaderboard-all-active').checked ? 'All active prompts (' + scoped.prompts.length + ')' : 'Current prompt: ' + (scoped.prompts[0]?.name || 'No active prompt selected')} · ${selections.length} selected checks`;
    $('leaderboard-selection-message').textContent=selections.length?'Pass requires every selected item. Unreviewed or missing results remain pending. Recorded defaults and manual overrides count as they do in the checklist.':'Select at least one checklist item to evaluate.';
    $('leaderboard-ranking').innerHTML=groups.length?`<table><thead><tr><th>Version</th><th>Score / 100</th><th>First take</th><th>Within 3</th><th>Eventually passed</th><th>Tested</th><th>Requests / errors</th></tr></thead><tbody>${groups.map((g,i)=>`<tr><td><button type="button" data-leaderboard-group="${i}" aria-pressed="false">${esc(label(g))}${g.provisional?' · provisional':''}</button></td><td>${g.score===null?'Pending':g.score.toFixed(1)}</td><td>${g.firstTry}/${g.scored}</td><td>${g.withinThree}/${g.scored}</td><td>${g.eventual}/${g.tested}</td><td>${g.tested}/${g.total}</td><td>${g.jobs.length} / ${g.errors}</td></tr>`).join('')}</tbody></table>`:'<p class="hint">No takes for the selected scope yet.</p>';
    $('leaderboard-inspection').hidden=!groups.length;
    if(groups.length)inspectGroup(Math.max(0,groups.findIndex(g=>g.key===previousKey)));
  }
  $('open-pitch-leaderboard').onclick=()=>{
    const project=getProject();if(!project)return;
    try { $('leaderboard-all-active').checked = localStorage.getItem(`damage-leaderboard-scope:${project.id}`) !== 'current'; } catch { $('leaderboard-all-active').checked = true; }
    criteria=leaderboardCriteria(project);
    let saved;
    try { saved=JSON.parse(localStorage.getItem(storageKey())); } catch {}
    selections=Array.isArray(saved)?saved.filter(s=>criteria.some(c=>c.id===s.id)).map(s=>({id:s.id,minScore:Math.max(1,Math.min(5,Number(s.minScore)||4))})):criteria.filter(c=>c.evaluator||c.octaveOf).map(c=>({id:c.id,minScore:4}));
    if (!saved && !selections.length) selections=criteria.filter(c=>c.type==='binary').map(c=>({id:c.id,minScore:4}));
    $('leaderboard-criteria').innerHTML=criteria.length?criteria.map(c=>{
      const selected=selections.find(s=>s.id===c.id);
      return `<div class="leaderboard-check"><label><input type="checkbox" data-leaderboard-criterion="${esc(c.id)}" ${selected?'checked':''}>${esc(c.name)}</label>${c.type==='score'?`<label>Minimum score <select data-leaderboard-threshold="${esc(c.id)}" aria-label="Minimum passing score for ${esc(c.name)}">${[1,2,3,4,5].map(n=>`<option value="${n}" ${n===(selected?.minScore||4)?'selected':''}>${n}/5</option>`).join('')}</select></label>`:''}</div>`;
    }).join(''):'<p class="hint">No checklist items yet. Configure the generation checklist to add them.</p>';
    renderRanking();
    $('pitch-leaderboard-dialog').showModal();
  };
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
  $('leaderboard-singers').onclick=e=>{const button=e.target.closest('[data-leaderboard-take]');if(button){$('leaderboard-take').value=button.dataset.leaderboardTake;inspectTake(button.dataset.leaderboardTake);$('leaderboard-take').focus();}};
  $('leaderboard-take').onchange=()=>inspectTake($('leaderboard-take').value);
}
