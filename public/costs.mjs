// All stored USD amounts are integer millionths. A missing price is never free.
export const usd = value => value == null ? '—' : (value < 0 ? '−' : '') + '$' +
  (Math.abs(value) / 1e6).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 });
export const rateKey = d => [d.provider, d.model, d.resolution, d.draftMode ? 'draft' : 'standard'].join('|');
export const serviceName = id => ({runway:'Runway',modelark:'BytePlus',higgsfield:'Higgsfield'})[id] || id;
export function allAttempts(project) {
  const jobs = [...project.jobs, ...(project.jobArchives || []).filter(a=>!a.restoredAt).flatMap(a=>a.jobs)];
  return [...new Map(jobs.map(j=>[j.id,j])).values()];
}

function hasVideo(d, project) {
  return (d.references || []).some(id => {
    const mime = project?.assets?.find(a=>a.id===id)?.mime ||
      d.elementSnapshots?.find(s=>s.asset?.id===id)?.asset.mime;
    const type = mime?.split('/')[0] || d.assetAliases?.find(a=>a.assetId===id)?.mediaType?.toLowerCase();
    return !['image','audio'].includes(type);
  });
}

// https://docs.dev.runwayml.com/guides/pricing/ • list rates checked 2026-12-15.
// Use tenths of a credit to round Kling only once, at the end of the request.
export function quote(d, project, video = hasVideo(d, project)) {
  if (d.provider !== 'runway') {
    const rate = project?.costSettings?.rates?.[rateKey(d)];
    return rate ? { estimate: rate.second * d.duration, ...rate, basis: 'Project rate' }
      : { estimate: null, basis: 'Rate needed' };
  }
  let credits, upper = false;
  if (d.model === 'seedance2_5') {
    const rate = {'480p':20,'720p':30,'1080p':68}[d.resolution];
    upper = video;
    credits = Math.max(80, rate * d.duration + (video ? rate / 2 * 30 : 0));
  } else if (d.model === 'kling_4') {
    credits = Math.ceil(({'720p':157,'1080p':235}[d.resolution] * d.duration) / 10);
  } else credits = ({'gen4.5':12,gen4_turbo:5}[d.model]) * d.duration;
  return Number.isSafeInteger(credits) && credits > 0
    ? { estimate: credits * 10000, credits, upper, basis: 'Runway list · 2026-12-15' }
    : { estimate: null, basis: 'Rate needed' };
}

export function canRecordCharge(job) {
  return Boolean(job.assetId) || ['failed','expired','cancelled','submission_unknown','download_pending','succeeded'].includes(job.status);
}

export function attemptCost(job, project) {
  const record = job.cost || {};
  const legacy = !('estimate' in record);
  const price = legacy && job.draft?.provider === 'runway' ? quote(job.draft, project) : record;
  const estimate = price.estimate ?? null;
  const actual = record.manual ?? record.runwayUSD ?? null;
  const value = actual ?? record.tokenEstimate ?? estimate;
  const source = record.manual != null ? 'Manual' : record.runwayUSD != null ? 'Runway usage'
    : record.tokenEstimate != null ? 'Token estimate' : value == null ? 'Unpriced'
    : (legacy ? 'Repriced' : 'Estimate') + (price.upper ? ' · upper bound' : '');
  return { estimate, actual, value, source, legacy, basis: price.basis };
}

export function totals(jobs, project) {
  let matched = 0, forecast = 0, charged = 0, reportedCount = 0, manualCount = 0;
  let known = 0, unknown = 0, confirmed = 0, manual = 0, estimates = 0, estimateCount = 0;
  let approved = 0, delivered = 0, elapsed = 0, timed = 0, errors = 0, errorCost = 0, unpricedErrors = 0;
  let rejected = 0, rejectCost = 0, unpricedRejects = 0, repriced = 0;
  for (const j of jobs) {
    const {value,actual,legacy,estimate} = attemptCost(j, project);
    if (actual != null && !legacy && estimate != null) {
      matched++; forecast += estimate; charged += actual;
    }
    if (value == null) unknown++;
    else {
      known += value;
      if (actual == null) { estimates += value; estimateCount++; if (legacy) repriced++; }
      else if (j.cost.manual != null) { manual += value; manualCount++; }
      else { confirmed += value; reportedCount++; }
    }
    if (j.assetId) {
      delivered++;
      if (j.overallReview === 'pass') approved++;
      if (j.overallReview === 'fail') { rejected++; rejectCost += value ?? 0; if (value == null) unpricedRejects++; }
      if (j.cost?.elapsedMs != null) { elapsed += j.cost.elapsedMs; timed++; }
    } else if (['failed','cancelled','expired'].includes(j.status)) {
      errors++; errorCost += value ?? 0; if (value == null) unpricedErrors++;
    }
  }
  const per = n => n && !unknown ? Math.round(known/n) : null;
  return { priced:jobs.length-unknown, known, unknown, confirmed, manual, reportedCount, manualCount, matched, forecast, charged, estimates, estimateCount, repriced, delivered, approved,
    errors, errorCost, unpricedErrors, rejected, rejectCost, unpricedRejects, timed, averageMs: timed ? elapsed/timed : null,
    perDelivered: per(delivered), perApproved: per(approved), per };
}

export function budgetState(project, replacing = null) {
  const budget = project.costSettings?.budget;
  if (!budget) return null;
  let used = 0, reserved = 0;
  for (const j of allAttempts(project)) {
    if (j.cost?.budgetId !== budget.id) continue;
    used += attemptCost(j).value;
    if (j.id !== replacing && !j.assetId && !j.retryJobId && !j.autoRetryError &&
        ['submitting','queued','running','failed'].includes(j.status)) {
      reserved += (j.cost.estimate || 0) * Math.max(0,(j.retryPolicy?.maxRetries || 0) - (j.retryAttempt || 0));
    }
  }
  return { ...budget, used, reserved, remaining: budget.limit - used - reserved };
}

export function previewCosts(project, entries, retries = 0, replacing = null) {
  const prices = entries.map(e=>quote(e.draft,project,e.video));
  const unknown = prices.some(p=>p.estimate == null);
  const initial = unknown ? null : prices.reduce((sum,p,i)=>sum+p.estimate*entries[i].count,0);
  const maximum = unknown ? null : initial*(1+retries);
  const budget = budgetState(project,replacing);
  const block = !budget ? '' : unknown ? 'Set a rate for this model before using a budget.'
    : maximum > budget.remaining ? 'This request exceeds the available budget.' : '';
  return { prices, initial, maximum, budget, block };
}
