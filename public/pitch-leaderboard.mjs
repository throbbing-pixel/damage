import { criteriaFor, effectiveReview } from './reviews.mjs';
import { jobsForActivePrompts } from './generations.mjs';

// Compare reusable wording/settings, while allowing each singer their own variables/media.
function cohortKey(draft) {
  const source = draft.templateSource || {};
  return JSON.stringify([source.templateId || source.versionId || '',source.version || null,
    draft.prompt || '',(draft.sections || []).map(s=>[s.title || '',s.text || '']),
    (draft.referenceRoles || []).map(r=>[r.referenceId,r.snippet]),
    ['provider','model','duration','resolution','ratio','audio','draftMode'].map(k=>draft[k] ?? null)]);
}
export function pitchOutcome(job) {
  const runs = (job.pitchAnalyses || []).filter(r=>(!r.assetId || r.assetId===job.assetId) && ['pass','fail','inconclusive','error'].includes(r.status));
  const run = [...runs].sort((a,b)=>(b.createdAt || '').localeCompare(a.createdAt || '')).at(0);
  return run?.status === 'pass' || run?.status === 'fail' ? run.status : 'pending';
}
// An explicit empty selection is pending, never a vacuous pass.
export function checklistOutcome(job, selections) {
  if (!selections.length) return 'pending';
  const criteria = criteriaFor(job);
  const ordered = {...job, pitchAnalyses:[...(job.pitchAnalyses || [])].sort((a,b)=>(b.createdAt || '').localeCompare(a.createdAt || ''))};
  const outcomes = selections.map(({id,minScore=4})=>{
    const criterion=criteria.find(c=>c.id===id);
    if (!criterion) return 'pending';
    const value=effectiveReview(ordered,id).value;
    if (criterion.type==='score') return typeof value==='number' ? value>=minScore?'pass':'fail' : 'pending';
    return value==='pass'||value==='fail' ? value : 'pending';
  });
  return outcomes.includes('fail')?'fail':outcomes.every(v=>v==='pass')?'pass':'pending';
}
export function leaderboardCriteria(project) {
  const byId=new Map();
  for (const c of [...(project.reviewCriteria || []),...(project.jobs || []).flatMap(criteriaFor)]) {
    if (!byId.has(c.id)) byId.set(c.id,c);
  }
  return [...byId.values()];
}
export function leaderboardScope(project, { allActive = true, promptId = null } = {}) {
  const prompts = (project.prompts || []).filter(p => !p.deletedAt && !p.archivedAt && (allActive || p.id === promptId));
  return { ...project, prompts, jobs: jobsForActivePrompts(project.jobs || [], prompts) };
}
export function pitchLeaderboard(project, selections) {
  const outcome=job=>selections===undefined?pitchOutcome(job):checklistOutcome(job,selections);
  const active = (project.prompts || []).filter(p=>!p.deletedAt&&!p.archivedAt);
  const jobs = jobsForActivePrompts(project.jobs || [],active).reverse().sort((a,b)=>(a.createdAt || '').localeCompare(b.createdAt || ''));
  const groups = new Map();
  for (const job of jobs) {
    const key = cohortKey(job.draft), source = job.draft.templateSource || {};
    if (!groups.has(key)) groups.set(key,{key,version:source.version || null,name:source.name || 'Untemplated prompt',jobs:[],singers:[],firstDate:job.createdAt});
    groups.get(key).jobs.push(job);
  }
  const variants = new Map();
  for (const group of groups.values()) {
    const source = group.jobs[0].draft.templateSource || {};
    const family = JSON.stringify([source.templateId || source.versionId || '',group.version]);
    const variant = (variants.get(family)||0)+1; variants.set(family,variant); group.variant=variant;
    for (const prompt of active) {
      const takes = group.jobs.filter(j=>j.draft.promptId ? j.draft.promptId===prompt.id : j.draft.title===prompt.name);
      if (!takes.length) continue;
      // A 1080p final derives from its draft, so it isn't an independent retry.
      const completed = takes.filter(j=>j.assetId&&!j.sourceDraftJobId);
      const outcomes = completed.slice(0,3).map(outcome), firstPass = outcomes.indexOf('pass');
      const pending = outcomes.slice(0,firstPass<0?3:firstPass+1).includes('pending');
      const score = !outcomes.length || pending ? null : firstPass>=0 ? [100,75,50][firstPass] : 0;
      const allOutcomes = completed.map(outcome), successIndex = allOutcomes.indexOf('pass');
      const variableSets = new Map();
      for (const take of completed.length ? completed : takes) {
        const variables = (take.draft.variables || []).map(v=>({name:v.name,value:v.value || v.defaultValue || ''}));
        const key = JSON.stringify([...variables].sort((a,b)=>a.name.localeCompare(b.name)));
        if (!variableSets.has(key)) variableSets.set(key,{variables,takes:[]});
        variableSets.get(key).takes.push(take);
      }
      const primaryTake = completed[successIndex] || completed.at(-1) || takes.at(-1);
      group.singers.push({successAttempt:successIndex<0?null:successIndex+1,
        failuresBeforeSuccess:successIndex<0?null:allOutcomes.slice(0,successIndex).filter(s=>s==='fail').length,
        failures:allOutcomes.filter(s=>s==='fail').length,passes:allOutcomes.filter(s=>s==='pass').length,
        pendingCount:allOutcomes.filter(s=>s==='pending').length,
        errors:takes.filter(j=>!j.assetId&&['failed','cancelled','expired','submission_unknown'].includes(j.status)).length,
        primaryTakeId:primaryTake.id,variableSets:[...variableSets.values()],id:prompt.id,name:prompt.name,takes,completed:completed.length,score,
        firstPass:firstPass<0?null:firstPass+1,pending,withinThree:firstPass>=0,
        eventual:completed.some(j=>outcome(j)==='pass'),
        provisional:score===null || firstPass<0&&completed.length<3});
    }
    group.singers.sort((a,b)=>Number(a.successAttempt===null)-Number(b.successAttempt===null)
      || (a.successAttempt??Infinity)-(b.successAttempt??Infinity)
      || a.failures-b.failures || a.name.localeCompare(b.name));
    const scored=group.singers.filter(s=>s.score!==null);
    group.score=scored.length ? scored.reduce((sum,s)=>sum+s.score,0)/scored.length : null;
    group.tested=group.singers.filter(s=>s.completed>0).length;
    group.scored=scored.length; group.total=active.length;
    group.firstTry=scored.filter(s=>s.firstPass===1).length;
    group.withinThree=scored.filter(s=>s.withinThree).length;
    group.eventual=group.singers.filter(s=>s.eventual).length;
    group.errors=group.jobs.filter(j=>!j.assetId&&['failed','cancelled','expired','submission_unknown'].includes(j.status)).length;
    group.provisional=group.scored<group.total||group.singers.some(s=>s.provisional);
  }
  // Complete comparisons lead; partially tested variants never outrank them on tiny samples.
  return [...groups.values()].sort((a,b)=>Number(a.provisional)-Number(b.provisional) || (b.score??-1)-(a.score??-1) || b.scored-a.scored);
}
