import { validateToolEvaluator } from './tool-settings.mjs';
import { validatePitchSettings } from './pitch-settings.mjs';
const fail = message => { throw Object.assign(new Error(message), { status: 400 }); };
export function validateCriteria(input = []) {
  if (!Array.isArray(input) || input.length > 40) fail('Use up to 40 review criteria.');
  const ids = new Set();
  return input.map(c => {
    if (!c || typeof c.id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(c.id) || ids.has(c.id) || ['__proto__', 'constructor', 'prototype'].includes(c.id)) fail('Review criteria need unique IDs.');
    ids.add(c.id);
    if (!['binary', 'score'].includes(c.type) || typeof c.name !== 'string' || !c.name.trim() || c.name.length > 160) fail('Give each criterion a name and a valid type.');
    for (const key of ['expected', 'guidance']) if (c[key] !== undefined && (typeof c[key] !== 'string' || c[key].length > 2000)) fail('Review guidance and expected values must be text up to 2,000 characters.');
    if (c.failOverallOnFail !== undefined && (typeof c.failOverallOnFail !== 'boolean' || c.failOverallOnFail && c.type !== 'binary')) fail('Automatic overall failure requires a Pass / Fail criterion.');
    if (c.evaluator && c.type !== 'binary') fail('Automatic analysis requires a Pass / Fail criterion.');
    if (c.defaultValue !== undefined && (c.type !== 'binary' || !['pass','fail'].includes(c.defaultValue))) fail('A default result must be Pass or Fail for a Pass / Fail criterion.');
    if (c.octaveOf !== undefined && (c.type !== 'binary' || typeof c.octaveOf !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(c.octaveOf) || c.octaveOf===c.id)) fail('Choose a source pitch criterion for octave checks.');
    if (c.pitchMetric !== undefined && (c.pitchMetric!=='note' || c.type!=='binary' || c.evaluator?.id !== 'pitch')) fail('Note checks require pitch analysis.');
    return { ...(c.octaveOf ? {octaveOf:c.octaveOf}:{}), ...(c.pitchMetric ? {pitchMetric:c.pitchMetric}:{}), ...(c.defaultValue !== undefined ? { defaultValue:c.defaultValue } : {}), ...(c.failOverallOnFail !== undefined ? { failOverallOnFail: c.failOverallOnFail } : {}), ...(c.evaluator ? { evaluator: c.evaluator.id === 'pitch' ? validatePitchSettings(c.evaluator) : validateToolEvaluator(c.evaluator) } : {}), id: c.id, name: c.name.trim(), type: c.type, expected: c.expected || '', guidance: c.guidance || '' };
  });
}
export function snapshotCriteria(criteria, draft) {
  const values = new Map((draft.variables || []).map(v => [v.name, v.value || v.defaultValue || '']));
  const expand = text => text.replace(/\{([a-zA-Z][a-zA-Z0-9_-]*)\}/g, (match, name) => values.get(name) || match);
  return validateCriteria(criteria).map(c => ({ ...c, name: expand(c.name), expected: expand(c.expected), guidance: expand(c.guidance) }));
}
export function criteriaFor(job) { return job.reviewCriteria || snapshotCriteria(job.draft?.reviewCriteria || [], job.draft || {}); }
export function reviewPatch(job, input) {
  const criterion = criteriaFor(job).find(c => c.id === input?.criterionId);
  if (!criterion) fail('Choose a criterion attached to this generation.');
  const previous = job.reviews?.[criterion.id] || { comment: '' };
  if (!Object.keys(input).every(k => ['criterionId', 'value', 'comment'].includes(k))) fail('Invalid review fields.');
  const value = Object.hasOwn(input, 'value') ? input.value : previous.value;
  if (!(value === undefined && !Object.hasOwn(input, 'value') || value === null || value === 'uncertain' || (criterion.type === 'binary' ? ['pass', 'fail'].includes(value) : Number.isInteger(value) && value >= 1 && value <= 5))) fail('Choose Pass, Fail, Can’t tell, or a score from 1–5 for this criterion.');
  const comment = Object.hasOwn(input, 'comment') ? input.comment : previous.comment ?? '';
  if (typeof comment !== 'string' || comment.length > 4000) fail('Review comments must be text up to 4,000 characters.');
  return { ...(value !== undefined ? { value } : {}), comment, updatedAt: new Date().toISOString() };
}
export function pitchMetricResult(run, metric) {
  if (!run || run.status==='inconclusive' || !['pass','fail'].includes(run.status)) return 'uncertain';
  const parse = note => /^([A-G])([#b]?)(-?\d)/.exec(note || '');
  const target=parse(run.settings?.targetNote || run.targetNote);
  if (!target) return 'uncertain';
  const midi=m=>(Number(m[3])+1)*12+({C:0,D:2,E:4,F:5,G:7,A:9,B:11}[m[1]])+(m[2]==='#'?1:m[2]==='b'?-1:0);
  const targetMidi=run.settings?.targetMidi ?? midi(target);
  let percent=metric==='note'?run.noteMatchPercent:run.octaveMatchPercent;
  if(percent===undefined){
    if(metric==='note' && (run.settings?.toleranceCents??50)!==50)return 'uncertain';
    let total=0,matched=0;
    for(const [note,count] of Object.entries(run.noteCounts || {})){
      const parsed=parse(note);if(!parsed)continue;total+=count;const n=midi(parsed);
      if(metric==='note' ? ((n-targetMidi)%12+12)%12===0 : Math.floor(n/12)===Math.floor(targetMidi/12))matched+=count;
    }
    if(!total)return 'uncertain';percent=100*matched/total;
  }
  return percent >= (run.settings?.minimumMatchPercent??80) ? 'pass':'fail';
}
export function effectiveReview(job, id) {
  const manual = job.reviews?.[id];
  if (manual && Object.hasOwn(manual, 'value')) return manual;
  const criterion = criteriaFor(job).find(c=>c.id === id);
  const sourceId=criterion?.octaveOf || id;
  const analysis = (job.pitchAnalyses || []).find(r => r.criterionId === sourceId && r.assetId === job.assetId && ['pass','fail','inconclusive'].includes(r.status));
  if (analysis) return {...manual, value: criterion?.octaveOf ? pitchMetricResult(analysis,'octave') : criterion?.pitchMetric==='note' ? pitchMetricResult(analysis,'note') : analysis.status === 'inconclusive' ? 'uncertain' : analysis.status, automated: true};
  const pending = (job.pitchAnalyses || []).some(r=>r.criterionId === sourceId && r.assetId === job.assetId);
  return !pending && criterion?.defaultValue ? {...manual,value:criterion.defaultValue,defaulted:true} : manual || {};
}
export function reviewSummary(job) {
  const criteria = criteriaFor(job);
  if (!criteria.length) return overallReview(job) ? `Overall ${overallReview(job)}` : 'No checklist';
  let failed = 0, passed = 0, unreviewed = 0, uncertain = 0;
  const scores = [];
  for (const c of criteria) {
    const value = effectiveReview(job,c.id).value;
    if (value == null) unreviewed++;
    else if (value === 'uncertain') uncertain++;
    else if (value === 'fail') failed++;
    else if (value === 'pass') passed++;
    else scores.push(`${c.name} ${value}/5`);
  }
  return [overallReview(job) && `Overall ${overallReview(job)}`, failed && `${failed} failed`, passed && `${passed} passed`, unreviewed && `${unreviewed} unreviewed`, uncertain && `${uncertain} can’t tell`, ...scores].filter(Boolean).join(' · ');
}
export function matchesReviewFilter(job, filter) {
  const criteria = criteriaFor(job);
  if (!filter) return true;
  if (filter === 'unreviewed' && overallReview(job)) return false;
  if (filter === 'failed' && overallReview(job) === 'fail') return true;
  if (filter === 'unreviewed') return !criteria.length || criteria.some(c => effectiveReview(job,c.id).value == null);
  if (filter === 'failed') return criteria.some(c => effectiveReview(job,c.id).value === 'fail');
  if (filter.startsWith('criterion:')) return effectiveReview(job,filter.slice(10)).value === 'fail';
  return true;
}

export function overallReview(job) { return ['pass', 'fail'].includes(job.overallReview) ? job.overallReview : null; }
export function pitchAnalysisSummary(run) {
  const target = run.settings?.targetNote || run.targetNote;
  const threshold = run.settings?.minimumMatchPercent ?? 80;
  const labels = {pass:'Pass',fail:'Fail',uncertain:'Can’t tell'};
  const metric = (name, key, result) => `${name}: ${labels[result] || 'Can’t tell'}${Number.isFinite(run[key]) ? ` — ${run[key]}% match` : ' — match not recorded'}`;
  const exact = ['pass','fail'].includes(run.status) ? run.status : 'uncertain';
  return [
    `Pitch analysis${run.createdAt ? ` · ${run.createdAt}` : ''}`,
    [target && `Target: ${target}`, run.measuredNote && `Measured: ${run.measuredNote}${Number.isFinite(run.measuredHz) ? ` (${run.measuredHz} Hz)` : ''}`].filter(Boolean).join(' · '),
    metric('Note (ignoring octave)', 'noteMatchPercent', pitchMetricResult(run,'note')),
    metric('Octave', 'octaveMatchPercent', pitchMetricResult(run,'octave')),
    metric('Exact pitch (note + octave)', 'matchPercent', exact),
    `Required match: ${threshold}%${Number.isFinite(run.voicedCoveragePercent) ? ` · Voiced coverage: ${run.voicedCoveragePercent}%` : ''}`,
    run.status === 'inconclusive' && 'Inconclusive — not enough reliable evidence to pass or fail.',
    !['pass','fail','inconclusive'].includes(run.status) && `Analysis status: ${run.status || 'unknown'}`,
    run.reason, run.error, run.notes && (typeof run.notes === 'string' ? run.notes : JSON.stringify(run.notes))
  ].filter(Boolean).join('\n');
}
export function generationNotes(job) {
  const notes = job.overallReviewSource === 'checklist' && job.overallReviewReason ? [`Overall review failed automatically: ${job.overallReviewReason}`] : [];
  for (const [id, review] of Object.entries(job.reviews || {})) if (review.comment) notes.push(`${criteriaFor(job).find(c => c.id === id)?.name || id}: ${review.comment}`);
  for (const run of job.pitchAnalyses || []) {
    notes.push(run.evaluator && run.evaluator !== 'pitch' ? `${run.toolName || 'Tool analysis'} · ${run.createdAt} · ${run.status}\n${run.summary || run.error || ''}` : pitchAnalysisSummary(run));
  }
  for (const [id, error] of Object.entries(job.pitchSetupErrors || {})) notes.push(`Pitch setup (${id}): ${error}`);
  return notes;
}

export function reviewDigest(job) {
  const groups = { pass: [], fail: [], scores: [], pending: [] };
  for (const criterion of criteriaFor(job)) {
    const result = effectiveReview(job, criterion.id), value = result.value;
    const label = criterion.name + (result.automated ? ' (automatic)' : result.defaulted ? ' (default)' : '');
    if (value === 'pass' || value === 'fail') groups[value].push(label);
    else if (typeof value === 'number') groups.scores.push(`${label}: ${value}/5`);
    else groups.pending.push(label + (value === 'uncertain' ? ' (can’t tell)' : ''));
  }
  return groups;
}
