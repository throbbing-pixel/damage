import { allAttempts, attemptCost, budgetState, canRecordCharge, previewCosts, rateKey, serviceName, totals, usd } from './costs.mjs';
import { promptTakeRevisions } from './generations.mjs';

const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const dollars = value => value == null ? '' : value/1e6;
const micros = value => value.trim()==='' ? null : Math.round(Number(value)*1e6);
const amount = t => t.unknown && !t.priced ? 'Unpriced' : (t.estimateCount ? '≈' : '') + usd(t.known) + (t.unknown ? ' + ?' : '');
const unitCost = (t,value) => (t.estimateCount && value!=null ? '≈' : '')+usd(value);
const seconds = ms => ms == null ? '—' : (ms/1000).toFixed(1)+'s';
const table = (head, rows) => rows.length ? `<table><thead><tr>${head.map(h=>`<th>${h}</th>`).join('')}</tr></thead>
  <tbody>${rows.map(row=>`<tr>${row.map(cell=>`<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody></table>`
  : '<p class="hint">No attempts yet. Open Generate video to check the price of your first take.</p>';

export function costBadge(project) {
  $('open-costs').disabled = !project;
  if ($('cost-dialog').open) $('cost-dialog').dispatchEvent(new Event('cost-refresh'));
  const jobs = project && allAttempts(project);
  $('cost-total').textContent = jobs?.length ? amount(totals(jobs,project)) : '';
}

export function showQuote(project,entries,retries) {
  const {prices,initial,maximum,budget,block} = previewCosts(project,entries,retries);
  const unit = new Set(prices.map(p=>p.estimate)).size===1 && initial!=null;
  const info = [];
  if (unit) info.push(usd(prices[0].estimate)+' / take'+(prices[0].credits ? ' ('+prices[0].credits+' credits)' : ''));
  else if (entries.length && initial!=null) {
    const amounts = prices.map(p=>p.estimate);
    info.push(usd(Math.min(...amounts))+'–'+usd(Math.max(...amounts))+' / take');
  }
  if (retries && maximum!=null) info.push(usd(maximum)+' with all retries');
  if (budget) info.push(usd(budget.remaining)+' available');
  if (prices.some(p=>p.upper)) info.push('Upper bound with 30s of reference video');
  if (block) info.push(block);
  else if (initial==null) info.push('Add a rate to estimate this batch.');
  else if (!entries.length) info.push('Select a prompt');
  const control = $('generation-cost');
  control.classList.toggle('blocked',Boolean(block));
  control.innerHTML = `What’s the DAMAGE? ↗ <strong>${initial==null?'Unpriced':usd(initial)+' est.'}</strong><span>${info.join(' · ')}</span>`;
  return Boolean(block);
}

function summary(jobs,project) {
  const t = totals(jobs,project);
  const card = (title,value,detail) => `<section><small>${title}</small><strong>${value}</strong><small>${detail}</small></section>`;
  const partial = (cost,missing,n) => missing && missing===n ? 'Unpriced' : usd(cost)+(missing?' + ?':'');
  return `<div>${card(t.unknown?'Priced subtotal':'Project total','<span class="cost-accent">'+amount(t)+'</span>',jobs.length+' attempts · '+t.unknown+' unpriced')}
    ${card('Per delivered take',unitCost(t,t.perDelivered),t.delivered+' delivered')}
    ${card('Per approved take',unitCost(t,t.perApproved),t.approved+' overall passes')}
    ${card('Mean time to result',seconds(t.averageMs),t.timed+' deliveries timed')}</div>
    <p class="hint">Runway reported <b>${usd(t.reportedCount ? t.confirmed : null)}</b> · Manually entered <b>${usd(t.manualCount ? t.manual : null)}</b> · Estimates <b>${usd(t.estimateCount ? t.estimates : null)}</b> (${t.estimateCount} attempts${t.repriced?', '+t.repriced+' repriced at current list rates':''})</p>
    ${t.matched ? `<p class="hint">On ${t.matched} matched attempts · ${usd(t.forecast)} quoted → ${usd(t.charged)} charged · ${usd(t.charged-t.forecast)} difference</p>` : ''}
    <p class="hint">${t.errors} failed, cancelled or expired · ${partial(t.errorCost,t.unpricedErrors,t.errors)} &nbsp; / &nbsp; ${t.rejected} rejected in review · ${partial(t.rejectCost,t.unpricedRejects,t.rejected)}</p>`;
}

function compare(jobs, project) {
  const mode = $('cost-group').value, groups = new Map();
  const revisions = mode==='version' && promptTakeRevisions(jobs);
  for (const j of jobs) {
    const d = j.draft, service = serviceName(j.provider || d.provider || 'modelark');
    const prompt = d.title || 'Untitled', template = d.templateSource;
    const group = (id,name) => {
      if (!groups.has(id)) groups.set(id,{name,items:[]});
      groups.get(id).items.push(j);
    };
    if (mode==='element') {
      const versions = new Map((d.elementSnapshots || []).map(e=>[e.versionId,e]));
      if (!versions.size) group(null,'No recorded element');
      for (const [id,e] of versions) group(id,e.name+' v'+e.version);
    } else if (mode==='prompt') group(d.promptId || prompt,prompt);
    else if (mode==='version') {
      const r = revisions.get(j.id);
      const version = (template?.name || 'Untemplated')+' '+(r?.version ? r.label : 'revision '+(1+(r?.minor || 0)));
      group(JSON.stringify([d.promptId || prompt,template?.versionId,version]),prompt+' · '+version);
    } else if (mode==='batch') group(j.batchId,j.batchId ? j.batchId.slice(0,8) : 'Outside a batch');
    else if (mode==='template') group(template?.versionId,template ? template.name+' v'+template.version : 'Untemplated');
    else if (mode==='provider') group(service,service);
    else group(service+'|'+d.model,service+' · '+d.model);
  }
  const rows = [...groups.values()].map(({name,items})=>{
    const t = totals(items,project);
    const reviewed = t.approved+t.rejected;
    return [esc(name),items.length,t.delivered,reviewed ? `${t.approved}/${reviewed} · ${Math.round(t.approved/reviewed*100)}%` : '—',amount(t),unitCost(t,t.perDelivered),unitCost(t,t.perApproved)];
  });
  $('cost-comparison').innerHTML = table(['Group','Attempts','Delivered','Approved / reviewed','Cost','/ delivered','/ approved'],rows);
  $('cost-method').textContent = '≈ includes estimates. + ? means missing prices. Unit costs divide all attempts, including archived takes and retries, by deliveries or overall passes. Missing prices hide unit costs. Time includes polling delay. Failed requests keep their estimates until reconciled.' +
    (mode==='element' ? ' Each element includes the full cost of every take using it. Rows overlap.' : '');
}

function ledger(jobs,project) {
  $('cost-ledger').innerHTML = table(['Prompt · attempt','Result','Time','Estimate','Charge','Basis',''],jobs.map(j=>{
    const c = attemptCost(j,project);
    const detail = [j.cost?.usedCredits!=null ? j.cost.usedCredits+' credits' : '',j.cost?.tokens!=null ? j.cost.tokens+' tokens' : '',j.retryOfJobId?'Retry':'',j.sourceDraftJobId?'Final':''].filter(Boolean).join(' · ');
    return [esc(j.draft.title || 'Untitled')+'<small>'+esc(new Date(j.createdAt).toLocaleString())+' · '+esc(j.id.slice(0,8))+'</small>',
      esc(j.overallReview || j.status),seconds(j.cost?.elapsedMs),usd(c.estimate),usd(c.actual),
      esc(c.source)+(j.cost?.tokenEstimate!=null?' '+usd(j.cost.tokenEstimate):'')+'<small>'+esc(detail)+'</small>',
      canRecordCharge(j) ? `<button data-charge="${esc(j.id)}">Edit</button>` : 'Pending'];
  }));
}

export function ledgerCsv(jobs,project) {
  const rows = [['attempt','provider_task','created_at','batch','retry_of','final_of','prompt','template','seed','service','model','status','overall','elapsed_ms','original_estimate_usd','reported_credits','tokens','token_estimate_usd','manual_usd','effective_usd','source','rate_basis']];
  for (const j of jobs) {
    const c = attemptCost(j,project), d = j.draft;
    rows.push([j.id,j.providerId,j.createdAt,j.batchId,j.retryOfJobId,j.sourceDraftJobId,d.title,d.templateSource?.versionId,d.seed,j.provider || d.provider,d.model,j.status,j.overallReview,j.cost?.elapsedMs,
      dollars(j.cost?.estimate),j.cost?.usedCredits,j.cost?.tokens,dollars(j.cost?.tokenEstimate),dollars(j.cost?.manual),dollars(c.value),c.source,c.basis]);
  }
  const cell = v => '"'+(typeof v==='string' && /^\s*[=+@-]/.test(v) ? "'" : '')+String(v??'').replaceAll('"','""')+'"';
  return rows.map(row=>row.map(cell).join(',')).join('\r\n');
}

export function setupCosts({api,getProject,getConfig,readDraft,refresh,renderGenerate}) {
  const dialog = $('cost-dialog'), models = new Map();
  let project, jobs;
  function rateInputs() {
    const key = $('cost-model').value, rate = project.costSettings?.rates?.[key];
    $('cost-second').value = dollars(rate?.second);
    $('cost-million').value = dollars(rate?.million);
    $('token-rate').hidden = models.get(key)?.provider!=='modelark';
  }
  function render(keepInputs = false) {
    project = getProject();
    jobs = allAttempts(project).sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
    const b = budgetState(project);
    $('cost-project').textContent = project.name+' · USD';
    $('cost-summary').innerHTML = summary(jobs,project);
    $('cost-count').textContent = jobs.length+' attempts';
    if (!keepInputs) $('budget-limit').value = dollars(b?.limit);
    $('budget-off').disabled = !b;
    $('budget-state').textContent = b ? `${usd(b.remaining)} available · ${usd(b.reserved)} reserved · since ${new Date(b.startedAt).toLocaleString()}` : 'No limit';
    $('sync-costs').disabled = !jobs.some(j=>j.cost?.tagProject===project.id);
    $('sync-costs').title = 'Only tagged Runway requests can be matched. Recent charges may take an hour.';
    $('export-costs').disabled = !jobs.length;
    compare(jobs,project);
    if ($('cost-history').open) ledger(jobs,project);
    if (!keepInputs) rateInputs();
  }
  dialog.addEventListener('cost-refresh',()=>{
    if (getProject()?.id!==project.id) dialog.close();
    else if (project!==getProject()) render(true);
  });
  async function action(input) {
    const status = $('cost-status'), id = project.id;
    if (status.ariaBusy==='true') return;
    status.ariaBusy='true';
    status.classList.remove('error');
    status.textContent = input ? 'Saving…' : 'Checking Runway…';
    try {
      const base = '/api/projects/'+id+'/costs';
      const report = input ? await api(base,'PATCH',input) : await api(base+'/runway','POST',{});
      await refresh(id);
      if (getProject()?.id!==id) return dialog.close();
      render();
      renderGenerate();
      status.textContent = input ? 'Saved.' : `${report.matched} of ${report.total} tagged attempts matched. Usage updates hourly.`;
    } catch (e) { status.textContent = e.message; status.classList.add('error'); }
    finally { status.ariaBusy='false'; }
  }
  function open(settings) {
    models.clear();
    for (const p of getConfig().providers.filter(p=>p.id!=='runway')) for (const m of p.models) {
      for (const resolution of m.resolutions || ['480p','720p']) {
        for (const draftMode of m.supportsDraft && resolution==='480p' ? [false,true] : [false]) {
          const item = {provider:p.id,model:m.id,resolution,draftMode};
          models.set(rateKey(item),item);
        }
      }
    }
    $('cost-model').replaceChildren(...[...models].map(([key,d])=>new Option(
      serviceName(d.provider)+' · '+getConfig().providers.find(p=>p.id===d.provider).models.find(m=>m.id===d.model).name+' · '+d.resolution+(d.draftMode?' draft':''),key)));
    const key = rateKey(readDraft());
    if (models.has(key)) $('cost-model').value = key;
    $('cost-settings').open = settings;
    $('cost-history').open = false;
    $('cost-status').textContent = 'Runway usage updates hourly. Older untagged requests require manual reconciliation.';
    $('cost-status').classList.remove('error');
    render();
    dialog.showModal();
    dialog.dispatchEvent(new Event('storage-usage'));
    dialog.querySelector('.dialog-panel-body').scrollTop = 0;
  }
  $('open-costs').onclick = ()=>open(false);
  $('generation-cost').onclick = ()=>open(true);
  $('cost-group').onchange = ()=>compare(jobs,project);
  $('cost-model').onchange = rateInputs;
  $('sync-costs').onclick = ()=>action();
  $('budget-form').onsubmit = e=>{e.preventDefault(); if ($('budget-limit').value) action({action:'limit',limit:micros($('budget-limit').value)});};
  $('budget-limit').required = true;
  $('budget-off').onclick = ()=>action({action:'limit',limit:null});
  $('rate-form').onsubmit = e=>{e.preventDefault();action({action:'rate',...models.get($('cost-model').value),second:micros($('cost-second').value),million:micros($('cost-million').value)});};
  $('cost-history').ontoggle = ()=>{if ($('cost-history').open) ledger(jobs,project);};
  $('cost-ledger').onclick = e=>{
    const job = jobs.find(j=>j.id===e.target.dataset.charge);
    if (!job) return;
    const value = prompt('Verified charge in USD for '+job.draft.title+' · '+(job.providerId || job.id)+'\nClear to restore automatic pricing.',dollars(job.cost?.manual));
    if (value===null) return;
    if (value.trim() && !/^(?:\d+|\d*\.\d{1,6})$/.test(value.trim())) { $('cost-status').textContent='Enter a nonnegative USD amount with up to six decimals.';return; }
    action({action:'manual',id:job.id,value:micros(value)});
  };
  $('export-costs').onclick = ()=>{
    const url = URL.createObjectURL(new Blob([ledgerCsv(jobs,project)],{type:'text/csv;charset=utf-8'}));
    const a = document.createElement('a');
    a.href=url; a.download='damage-costs-'+project.id+'.csv'; a.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  };
}
