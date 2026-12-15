import { randomUUID } from 'node:crypto';
import { assert, providers } from './domain.mjs';
import { allAttempts, canRecordCharge, previewCosts, rateKey } from '../public/costs.mjs';

const amount = n => Number.isSafeInteger(n) && n >= 0 && n <= 1e12;
export function updateCosts(project, input) {
  const settings = project.costSettings ||= { rates: {} };
  if (input.action === 'limit') {
    assert(input.limit === null || amount(input.limit), 'Enter a valid USD budget.');
    if (input.limit === null) delete settings.budget;
    else settings.budget = { ...(settings.budget || { id:randomUUID(), startedAt:new Date().toISOString() }), limit:input.limit };
  } else if (input.action === 'rate') {
    const {provider,model,resolution,draftMode,second,million} = input;
    const m = providers.find(p=>p.id===provider && p.id!=='runway')?.models.find(m=>m.id===model);
    assert(m && (m.resolutions || ['480p','720p']).includes(resolution) && typeof draftMode==='boolean' &&
      (!draftMode || (m.supportsDraft && resolution==='480p')), 'Select a valid model and resolution.');
    if (second === null) delete settings.rates[rateKey(input)];
    else {
      assert(amount(second) && second>0 && second<=1e9, 'Enter a positive estimate per output second.');
      assert(million == null || (provider==='modelark' && amount(million) && million>0), 'Invalid token rate.');
      settings.rates[rateKey(input)] = {second, million:million ?? null};
    }
  } else if (input.action === 'manual') {
    const job = allAttempts(project).find(j=>j.id===input.id);
    assert(job, 'Attempt not found.', 404);
    assert(canRecordCharge(job),
      'Wait for the request to finish before recording its charge.');
    assert(input.value === null || amount(input.value), 'Enter a valid USD charge.');
    job.cost ||= {};
    if (input.value === null) delete job.cost.manual;
    else job.cost.manual = input.value;
  } else assert(false,'Unknown cost setting.');
}

export function pricePlan(project, entries, retries=0, replacing=null) {
  const plan = previewCosts(project,entries,retries,replacing);
  assert(!plan.block,plan.block,409);
  return plan.prices.map((price,i)=>({
    ...price, ...(plan.budget ? {budgetId:plan.budget.id} : {}),
    ...(entries[i].draft.provider==='runway' ? {tagProject:project.id} : {}),
  }));
}

export function observeUsage(job,result) {
  const tokens = result.usage?.completion_tokens;
  if ((job.provider || job.draft.provider || 'modelark')==='modelark' && Number.isSafeInteger(tokens) && tokens>=0) {
    job.cost ||= {};
    job.cost.tokens = tokens;
    if (job.cost.million && ['succeeded','failed','cancelled','expired'].includes(result.status)) {
      job.cost.tokenEstimate = Math.round(tokens * (job.cost.million / 1e6));
    }
  }
  if (job.cost && 'estimate' in job.cost && ['succeeded','failed','cancelled','expired'].includes(result.status)) {
    job.cost.elapsedMs ??= Math.max(0,Date.now()-Date.parse(job.createdAt));
  }
}

// Recompute each tagged attempt from disjoint UTC windows. Missing rows stay unresolved.
// Update the project only after every page has been read successfully.
export async function syncUsage(project, runway) {
  const jobs = allAttempts(project).filter(j=>j.cost?.tagProject===project.id);
  assert(jobs.length, 'No tagged Runway attempts in this project.');
  const day = 86400000, date = ms=>new Date(ms).toISOString().slice(0,10);
  const first = jobs.reduce((min,j)=>Math.min(min,Date.parse(j.createdAt)),Date.now());
  const end = (Math.floor(Date.now()/day)+1)*day;
  const sums = new Map();
  for (let start=Math.floor(first/day)*day;start<end;start+=90*day) {
    const data = await runway.usage(project.id,date(start),date(Math.min(start+90*day,end)));
    assert(Array.isArray(data.resultsByTag),'Runway did not return tagged usage.',502);
    for (const row of data.resultsByTag) {
      assert(Array.isArray(row.usedCredits),'Invalid Runway usage report.',502);
      for (const {tag,amount} of row.usedCredits) {
        if (!tag?.startsWith('damagetake:')) continue;
        assert(Number.isFinite(amount),'Invalid Runway credit amount.',502);
        sums.set(tag,(sums.get(tag) || 0)+amount);
      }
    }
  }
  let matched = 0;
  const checkedAt = new Date().toISOString();
  for (const job of jobs) {
    const credits = sums.get('damagetake:'+job.id);
    if (credits == null) continue;
    Object.assign(job.cost,{usedCredits:credits,runwayUSD:Math.round(credits*10000),checkedAt});
    matched++;
  }
  return {matched, total:jobs.length};
}
