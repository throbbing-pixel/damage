import { pitchLeaderboard, pitchOutcome } from './pitch-leaderboard.mjs';
import { generationPrompt, promptTakeRevisions } from './generations.mjs';
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const $=id=>document.getElementById(id);
export function setupPitchLeaderboard(getProject) {
  let groups=[],selected=0,revisions=new Map();
  const label=g=>`${g.version ? 'v'+g.version : 'Untemplated'} · variant ${g.variant}`;
  function inspectTake(id) {
    const job=groups[selected]?.jobs.find(j=>j.id===id); if(!job)return;
    const prompt=generationPrompt(job.draft), vars=job.draft.variables || [];
    $('leaderboard-take-info').textContent=`${revisions.get(job.id)?.label || 'No template version'} · ${job.draft.provider || 'modelark'} · ${job.draft.model} · ${job.draft.duration}s · ${job.draft.resolution} · ${job.draft.ratio} · Pitch: ${pitchOutcome(job)}`;
    $('leaderboard-variables').innerHTML=vars.length?`<dl>${vars.map(v=>`<div><dt>{${esc(v.name)}}</dt><dd>${esc(v.value || v.defaultValue || '—')}</dd></div>`).join('')}</dl>`:'<p class="hint">No recorded variables.</p>';
    $('leaderboard-prompt-source').textContent=prompt.exact?'Exact recorded text sent to the provider.':'Reconstructed from the recorded snapshot; exact provider text was not saved for this older take.';
    $('leaderboard-compiled-prompt').textContent=prompt.text;
  }
  function inspectGroup(index) {
    selected=index;const g=groups[index];if(!g)return;
    document.querySelectorAll('[data-leaderboard-group]').forEach(b=>b.setAttribute('aria-pressed',String(Number(b.dataset.leaderboardGroup)===index)));
    $('leaderboard-version-title').textContent=`${g.name} · ${label(g)}`;
    $('leaderboard-singers').innerHTML=`<table><thead><tr><th>Prompt</th><th>Score</th><th>First pass</th><th>Completed takes</th></tr></thead><tbody>${g.singers.map(s=>`<tr><td>${esc(s.name)}</td><td>${s.score??'Pending'}${s.provisional?' · provisional':''}</td><td>${s.firstPass??(s.eventual?'After 3':'—')}</td><td>${s.completed}</td></tr>`).join('')}</tbody></table>`;
    $('leaderboard-take').innerHTML=[...g.jobs].reverse().map(j=>{
      const singer=g.singers.find(s=>s.takes.some(t=>t.id===j.id));
      const note=j.draft.variables?.find(v=>v.name==='note');
      return `<option value="${esc(j.id)}">${esc(singer?.name || j.draft.title)} · ${esc(note?.value || note?.defaultValue || '')} · ${esc(revisions.get(j.id)?.label || '—')} · ${esc(new Date(j.createdAt).toLocaleString())}${j.sourceDraftJobId?' · final render':''}</option>`;
    }).join('');
    inspectTake($('leaderboard-take').value);
  }
  $('open-pitch-leaderboard').onclick=()=>{
    const project=getProject();if(!project)return;
    groups=pitchLeaderboard(project);revisions=promptTakeRevisions(project.jobs || []);
    $('leaderboard-project').textContent=`${project.name} · Active prompts only · Pitch results only`;
    $('leaderboard-ranking').innerHTML=groups.length?`<table><thead><tr><th>Version</th><th>Score / 100</th><th>First take</th><th>Within 3</th><th>Eventually passed</th><th>Tested</th><th>Requests / errors</th></tr></thead><tbody>${groups.map((g,i)=>`<tr><td><button type="button" data-leaderboard-group="${i}" aria-pressed="false">${esc(label(g))}${g.provisional?' · provisional':''}</button></td><td>${g.score===null?'Pending':g.score.toFixed(1)}</td><td>${g.firstTry}/${g.scored}</td><td>${g.withinThree}/${g.scored}</td><td>${g.eventual}/${g.tested}</td><td>${g.tested}/${g.total}</td><td>${g.jobs.length} / ${g.errors}</td></tr>`).join('')}</tbody></table>`:'<p class="hint">No takes for the active prompts yet.</p>';
    $('leaderboard-inspection').hidden=!groups.length;
    if(groups.length)inspectGroup(0);
    $('pitch-leaderboard-dialog').showModal();
  };
  $('leaderboard-ranking').onclick=e=>{const button=e.target.closest('[data-leaderboard-group]');if(button)inspectGroup(Number(button.dataset.leaderboardGroup));};
  $('leaderboard-take').onchange=()=>inspectTake($('leaderboard-take').value);
}
