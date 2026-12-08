import { overallReview, reviewDigest, criteriaFor } from './reviews.mjs';
import { resolvedPrompt } from './variables.mjs';
import { isActivePrompt } from './project-prompts.mjs';

export function jobsForActivePrompts(jobs, prompts) {
  const active = prompts.filter(isActivePrompt);
  const ids = new Set(active.map(prompt => prompt.id)), names = new Set(active.map(prompt => prompt.name));
  return jobs.filter(job => job.draft.promptId ? ids.has(job.draft.promptId) : names.has(job.draft.title));
}

export function jobsForPrompt(jobs, prompt, { allProject = false } = {}) {
  if (allProject) return [...jobs];
  if (!prompt) return [];
  return jobs.filter(job => job.draft.promptId ? job.draft.promptId === prompt.promptId : job.draft.title === prompt.title);
}
export function pitchCheckPending(job) {
  return Boolean(job?.assetId && (job.pitchAnalyses || []).some(run => run.assetId === job.assetId && ['queued','running'].includes(run.status)));
}
export function promptSidebarStatus(jobs, prompt) {
  const takes = jobsForPrompt(jobs,prompt).sort((a,b)=>(b.createdAt || '').localeCompare(a.createdAt || '') || b.id.localeCompare(a.id));
  if (!takes.length) return {label:'No generations',tone:'neutral',kind:'empty'};
  if (takes.some(j=>['queued','running','submitting'].includes(j.status))) return {label:'Generating',tone:'info',kind:'spinner'};
  if (takes.some(pitchCheckPending)) return {label:'Checking pitch',tone:'info',kind:'spinner'};
  return {...takeReviewStatus(takes[0]),kind:'light'};
}
export function upscaleState(job, jobs) {
  if (job.sourceDraftJobId && job.draft.resolution === '1080p' && job.assetId) return '1080p final';
  if (jobs.some(other => other.sourceDraftJobId === job.id && other.draft.resolution === '1080p' && other.assetId)) return 'Upscaled to 1080p';
  if (jobs.some(other => other.sourceDraftJobId === job.id && ['queued', 'running', 'submitting'].includes(other.status))) return '1080p rendering';
  return '';
}

export function canRetryTake(job) {
  return !job.retryJobId && (job.status === 'succeeded' || (!job.assetId && ['failed', 'cancelled', 'expired', 'submission_unknown'].includes(job.status)));
}
// Use the latest submission, not watch/review state, to identify the current experiment.
export function latestSubmissionTakeIds(jobs) {
  const latest = [...jobs].sort((a,b)=>(b.createdAt || '').localeCompare(a.createdAt || ''))[0];
  if (!latest) return new Set();
  return new Set(jobs.filter(j => latest.batchId ? j.batchId === latest.batchId : j.id === latest.id).map(j=>j.id));
}
export function takeIsDimmed(job, watchedThisVisit = new Set()) {
  return Boolean(['submitting', 'queued', 'running'].includes(job.status) || job.error || ['failed', 'cancelled', 'expired', 'submission_unknown'].includes(job.status) || (job.watchedAt && !job.favorite && !watchedThisVisit.has(job.id)));
}
export function takeStatusTone(job, retryStatus = '') {
  if (/unconfirmed|scheduled/i.test(retryStatus)) return 'warning';
  if (/failed|stopped|limit reached/i.test(retryStatus)) return 'danger';
  if (/^Retrying/i.test(retryStatus)) return 'info';
  if (retryStatus === 'Retried') return 'success';
  if (job.status === 'submission_unknown' || job.status === 'expired') return 'warning';
  if (job.error || job.status === 'failed') return 'danger';
  if (job.status === 'succeeded') return 'success';
  if (['submitting', 'queued', 'running'].includes(job.status)) return 'info';
  return 'neutral';
}
export function takeRetryStatus(job, jobs, pending = false) {
  if (pending) return 'Retrying';
  if (!job.retryJobId) return job.autoRetryError ? 'Retry stopped' : job.nextRetryAt ? 'Retry scheduled' : job.status==='failed' && job.retryPolicy?.maxRetries>0 && (job.retryAttempt||0)>=job.retryPolicy.maxRetries ? 'Retry limit reached' : '';
  let retry = jobs.find(j => j.id === job.retryJobId);
  const seen=new Set([job.id]);
  while(retry?.retryJobId && !seen.has(retry.id)){seen.add(retry.id);retry=jobs.find(j=>j.id===retry.retryJobId)||retry;}
  const attempt=retry?.automaticRetry ? ` (${retry.retryAttempt}/${retry.retryPolicy.maxRetries})` : '';
  if (!retry || ['submitting', 'queued', 'running'].includes(retry.status)) return 'Retrying'+attempt;
  if (retry.status === 'submission_unknown') return 'Retry unconfirmed';
  if (['failed', 'cancelled', 'expired'].includes(retry.status)) return 'Retry failed'+attempt;
  return 'Retried';
}

export function generationPrompt(draft = {}) {
  if (draft.submittedPrompt) return { text: draft.submittedPrompt, exact: true };
  if (draft.resolvedPrompt) return { text: draft.resolvedPrompt, exact: false };
  try { return { text: resolvedPrompt(draft), exact: false }; }
  catch { return { text: [draft.prompt, ...(draft.sections || []).map(s => [s.title, s.text].filter(Boolean).join('\n'))].filter(Boolean).join('\n\n'), exact: false }; }
}

// A new iteration retains pinned media and variable values, but cannot write back
// into the reusable elements that supplied the original take's text.
export function draftFromTake(job, { promptId = null } = {}) {
  const draft = structuredClone(job.draft);
  draft.promptId = promptId;
  delete draft.submittedPrompt;
  delete draft.resolvedPrompt;
  for (const alias of draft.assetAliases || []) {
    alias.elementLinked = false;
    delete alias.elementSyncPending;
  }
  for (const section of draft.sections || []) if (section.elementBindingId) section.elementLinked = false;
  return draft;
}

export function selectedTakeId(jobs, currentId) {
  return jobs.some(job => job.id === currentId) ? currentId : jobs[0]?.id || null;
}

export function takeNumber(job, jobs) {
  // Number within the prompt, independently of review filters or list order.
  const siblings = jobsForPrompt(jobs, job.draft).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  return siblings.findIndex(item => item.id === job.id) + 1;
}

export function generationGroups(jobs, allJobs = jobs) {
  const byId = new Map(allJobs.map(j => [j.id, j])), groups = new Map();
  const batchFor = job => {
    const seen = new Set();
    while (job && !seen.has(job.id)) {
      seen.add(job.id); if (job.batchId) return job.batchId;
      job = byId.get(job.retryOfJobId || job.sourceDraftJobId);
    }
    return null;
  };
  for (const job of jobs) {
    const id = batchFor(job) || 'earlier-takes';
    if (!groups.has(id)) groups.set(id, { id, jobs: [], createdAt: job.createdAt || '' });
    const group = groups.get(id); group.jobs.push(job);
    if ((job.createdAt || '') < group.createdAt) group.createdAt = job.createdAt;
  }
  return [...groups.values()].sort((a,b) => b.createdAt.localeCompare(a.createdAt)).map(group => ({...group,
    passed: group.jobs.filter(j => overallReview(j) === 'pass').length,
    failed: group.jobs.filter(j => overallReview(j) === 'fail').length,
    errors: group.jobs.filter(j => j.error || ['failed','expired','submission_unknown'].includes(j.status)).length,
    running: group.jobs.filter(j => ['queued','running','submitting'].includes(j.status)).length
  }));
}

export function reviewRetryCandidates(jobs, allJobs = jobs) {
  return jobs.filter(job => job.overallReview === 'fail' && job.status !== 'submission_unknown' && canRetryTake(job) && !allJobs.some(other => other.retryOfJobId === job.id));
}
export function takeAttempt(job, jobs) {
  let count = 1; const seen = new Set([job.id]);
  while (job.retryOfJobId) {
    const parent = jobs.find(j => j.id === job.retryOfJobId);
    if (!parent || seen.has(parent.id)) break;
    seen.add(parent.id); count++; job = parent;
  }
  return count;
}

export function batchTakeSummary(job, jobs) {
  const group = generationGroups(jobs).find(g => g.jobs.some(j => j.id === job.id));
  const siblings = jobsForPrompt(group?.jobs || [job], job.draft).sort((a,b) => (a.createdAt || '').localeCompare(b.createdAt || '') || a.id.localeCompare(b.id));
  const index = siblings.findIndex(j => j.id === job.id), previous = siblings.slice(0, Math.max(0,index));
  return { number: index + 1, generated: previous.filter(j => j.status === 'succeeded').length,
    reviewed: previous.filter(j => j.overallReview === 'pass').length,
    reviewFailed: previous.filter(j => j.overallReview === 'fail').length,
    errors: previous.filter(j => j.error || ['failed','expired','submission_unknown'].includes(j.status)).length };
}
export function batchSettings(jobs) {
  const settings = [...new Set(jobs.map(j => `${j.draft.duration}s - ${j.draft.resolution}`))];
  return settings.length === 1 ? settings[0] : `Mixed: ${settings.join(' / ')}`;
}

// One current state per prompt; prior attempts remain evidence, not batch totals.
export function promptsInGeneration(jobs) {
  const groups = new Map();
  for (const job of jobs) {
    const key = job.draft.promptId || job.draft.title || job.id;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(job);
  }
  return [...groups].map(([id, attempts]) => {
    attempts.sort((a,b) => (b.createdAt || '').localeCompare(a.createdAt || '') || b.id.localeCompare(a.id));
    return { id, current: attempts[0], previous: attempts.slice(1) };
  });
}
export function currentBatchSummary(prompts) {
  const result = { passed: 0, failed: 0, errors: 0, running: 0, needsReview: 0 };
  for (const {current:job} of prompts) {
    if (['queued','running','submitting'].includes(job.status)) result.running++;
    else if (job.error || ['failed','expired','cancelled','submission_unknown'].includes(job.status)) result.errors++;
    else if (job.overallReview === 'pass') result.passed++;
    else if (job.overallReview === 'fail') result.failed++;
    else result.needsReview++;
  }
  return result;
}

// A take reports its own outcome even when a later retry succeeds.
export function takeGenerationStatus(job) {
  if (job.error || job.autoRetryError || ['failed','expired','submission_unknown'].includes(job.status)) return { label: 'Error', tone: 'danger' };
  const text = (job.status || 'unknown').replaceAll('_', ' ');
  return { label: text.replace(/^./, c => c.toUpperCase()), tone: takeStatusTone(job) };
}

export function promptStatusGroups(prompts) {
  const groups = [
    { id: 'succeeded', label: 'Succeeded', tone: 'success', prompts: [] },
    { id: 'running', label: 'Running', tone: 'info', prompts: [] },
    { id: 'review', label: 'Need review', tone: 'warning', prompts: [] },
    { id: 'review-failed', label: 'Failed review', tone: 'review-failed', prompts: [] },
    { id: 'error', label: 'Error', tone: 'danger', prompts: [] }
  ];
  for (const prompt of prompts) {
    const job = prompt.current;
    const id = ['queued','running','submitting'].includes(job.status) ? 'running'
      : job.error || ['failed','expired','cancelled','submission_unknown'].includes(job.status) ? 'error'
      : job.overallReview === 'pass' ? 'succeeded' : job.overallReview === 'fail' ? 'review-failed' : 'review';
    groups.find(g => g.id === id).prompts.push(prompt);
  }
  return groups.sort((a,b) => Number(a.prompts.length === 0) - Number(b.prompts.length === 0));
}

export function generationInfo(job) {
  const error = job.error || job.autoRetryError;
  if (error || ['failed','expired','cancelled','submission_unknown'].includes(job.status)) return `Error: ${error || job.status.replaceAll('_', ' ')}`;
  const failed = reviewDigest(job).fail;
  if (job.overallReview !== 'pass' && (job.overallReview === 'fail' || failed.length)) {
    const reason = failed.join(' · ') || job.overallReviewReason || 'Marked failed overall';
    return `Review: ${reason}${job.notes ? ` · ${job.notes}` : ''}`;
  }
  return job.notes || Object.entries(job.reviews || {}).filter(([,r])=>r.comment).map(([id,r])=>`${criteriaFor(job).find(c=>c.id===id)?.name || id}: ${r.comment}`).join(' · ');
}
export function sortGenerationPrompts(prompts, key = 'title', direction = 1) {
  const text = p => key === 'title' ? p.current.draft.title || '' : key === 'generation' ? takeGenerationStatus(p.current).label : key === 'review' ? p.current.overallReview === 'pass' ? 'Passed' : p.current.overallReview === 'fail' ? 'Failed' : 'Unreviewed' : generationInfo(p.current);
  return [...prompts].sort((a,b) => {
    const failures = (p, review) => [p.current,...p.previous].filter(j=>review ? j.overallReview === 'fail' : j.error || ['failed','expired','cancelled','submission_unknown'].includes(j.status)).length;
    const comparison = key === 'reviewFailures' ? failures(a,true)-failures(b,true) : key === 'genFailures' ? failures(a,false)-failures(b,false) : key === 'takes' ? (a.previous.length - b.previous.length) : text(a).localeCompare(text(b),undefined,{numeric:true,sensitivity:'base'});
    return direction * (comparison || (a.current.draft.title || '').localeCompare(b.current.draft.title || '') || a.id.localeCompare(b.id));
  });
}
export function errorRetryCandidates(jobs, allJobs = jobs) {
  return jobs.filter(job => !job.assetId && ['failed','expired','cancelled'].includes(job.status) && canRetryTake(job) && !allJobs.some(other=>other.retryOfJobId===job.id));
}

// Cap short lists at their content height, then share the remainder among tall lists.
export function statusListHeights(demands, available) {
  const heights = demands.map(() => 0);
  let pending = demands.map((_, i) => i), remaining = Math.max(0, available);
  while (pending.length) {
    const share = remaining / pending.length;
    const fitting = pending.filter(i => demands[i] <= share);
    if (!fitting.length) { pending.forEach(i => heights[i] = share); break; }
    for (const i of fitting) { heights[i] = demands[i]; remaining -= demands[i]; }
    pending = pending.filter(i => !fitting.includes(i));
  }
  return heights;
}

export function promptGenerationSummary(prompt) {
  const job = prompt.current, jobs = promptVersionJobs(job, [job,...prompt.previous]);
  const {errors,failed,succeeded} = promptVersionSummary(job,jobs), status = takeReviewStatus(job);
  if (status.label === 'Running') return {label:'Running',tone:'info',count:jobs.length,unit:'takes'};
  if (status.label === 'Error') return {label:'Error',tone:'danger',count:errors,unit:'errors'};
  if (status.label === 'Failed Review') return {label:'Failed review',tone:'review-failed',count:failed,unit:'failed reviews'};
  return {label:status.label === 'Succeeded' ? 'Succeeded' : 'Need review',tone:status.tone,count:status.label === 'Succeeded' ? succeeded : jobs.filter(j=>takeReviewStatus(j).label === 'Unreviewed').length,unit:'takes'};
}

export function takeReviewStatus(job) {
  if (['queued','running','submitting'].includes(job.status)) return {label:'Running',tone:'info'};
  if (generationErrorMessage(job)) return {label:'Error',tone:'danger'};
  if (pitchCheckPending(job)) return {label:'Checking pitch',tone:'info'};
  if (job.status === 'succeeded' && job.overallReview === 'pass') return {label:'Succeeded',tone:'success'};
  const failures = reviewDigest(job).fail;
  if (job.overallReview === 'fail' || failures.length) {
    const reason = failures.join(' · ') || job.overallReviewReason || '';
    return {label:'Failed Review',tone:'review-failed',...(reason ? {reason} : {})};
  }
  return {label:'Unreviewed',tone:'review-failed'};
}
function promptVersionJobs(job, jobs) {
  const promptKey = j => j.draft?.promptId || j.draft?.title || j.id;
  return jobs.filter(j=>promptKey(j) === promptKey(job) && templateVersionKey(j) === templateVersionKey(job));
}
function templateVersionKey(job) {
  const source = job.draft?.templateSource;
  return source ? JSON.stringify([source.templateId || '',source.versionId || source.version]) : '';
}
export function promptVersionGenerations(jobs, limit = 20) {
  return promptsInGeneration(jobs).map(prompt => {
    const groups = new Map();
    for (const job of [prompt.current,...prompt.previous]) {
      const key = templateVersionKey(job);
      if (!groups.has(key)) groups.set(key,{current:job,jobs:[]});
      groups.get(key).jobs.push(job);
    }
    return {...prompt,versions:[...groups.values()].slice(0,limit),versionCount:groups.size};
  });
}
export function promptVersionSummary(job, jobs) {
  const result = {succeeded:0,failed:0,errors:0};
  for (const take of promptVersionJobs(job,jobs)) {
    const status = takeReviewStatus(take).label;
    if (status === 'Succeeded') result.succeeded++;
    else if (status === 'Failed Review') result.failed++;
    else if (status === 'Error') result.errors++;
  }
  return result;
}

// Compare recorded inputs with the immediately preceding take of this prompt.
export function takeInputChanges(job, jobs) {
  if (!job) return [];
  const group = promptsInGeneration(jobs).find(p=>[p.current,...p.previous].some(j=>j.id === job.id));
  const ordered = group ? [group.current,...group.previous] : [], index = ordered.findIndex(j=>j.id === job.id);
  const previous = ordered[index+1];
  if (index < 0 || !previous) return [];
  return compareTakeInputs(previous.draft,job.draft);
}
function compareTakeInputs(before, after) {
  const changes = [];
  const values = draft => new Map((draft.variables || []).map(v=>[v.name,v.value || v.defaultValue || '']));
  const oldValues = values(before), newValues = values(after);
  for (const name of [...new Set([...oldValues.keys(),...newValues.keys()])].sort()) {
    if (oldValues.get(name) !== newValues.get(name)) changes.push(`{${name}}: ${oldValues.has(name) ? JSON.stringify(oldValues.get(name)) : '(not set)'} → ${newValues.has(name) ? JSON.stringify(newValues.get(name)) : '(removed)'}`);
  }
  const text = draft => JSON.stringify([draft.prompt || '',(draft.sections || []).map(s=>[s.title || '',s.text || '']),(draft.referenceRoles || []).map(r=>r.snippet || '')]);
  if (text(before) !== text(after) || (!changes.length && generationPrompt(before).text !== generationPrompt(after).text)) changes.push('Prompt text changed');
  const references = draft => JSON.stringify(draft.assetAliases?.length ? draft.assetAliases.map(a=>[a.id,a.source,a.assetId || a.url || '',a.mediaType || '']) : draft.references || []);
  if (references(before) !== references(after)) changes.push('Reference assets changed');
  for (const key of ['provider','model','duration','resolution','ratio','audio','seed','seedMode','draftMode']) {
    if (before[key] !== after[key]) changes.push(`${key}: ${String(before[key] ?? '(not recorded)')} → ${String(after[key] ?? '(not recorded)')}`);
  }
  return changes;
}

// Display revisions are reconstructed per prompt and template version, oldest first.
export function promptTakeRevisions(jobs) {
  const revisions = new Map();
  for (const prompt of promptsInGeneration(jobs)) {
    const versions = new Map();
    const chronological = [prompt.current,...prompt.previous].sort((a,b) => (a.createdAt || '').localeCompare(b.createdAt || '') || (a.batchId || '').localeCompare(b.batchId || '') || (a.batchIndex || 0) - (b.batchIndex || 0) || a.id.localeCompare(b.id));
    for (const job of chronological) {
      const key = templateVersionKey(job), previous = versions.get(key);
      const revisionInputs = take => {
        const selection = take.seedSelection, draft = take.draft;
        const selectedMode = selection?.mode === 'repeat' ? selection.originalMode : selection?.mode;
        const seedMode = selectedMode === 'sequence' ? 'sequence' : selectedMode === 'provider-random' ? 'provider-random' : selectedMode === 'random' ? 'random' : draft.seedMode || (draft.seed === -1 ? 'random' : 'fixed');
        return { ...draft, seedMode, seed: selectedMode === 'sequence' ? selection.startingSeed : selectedMode === 'random' ? -1 : draft.seed };
      };
      const changes = previous ? compareTakeInputs(revisionInputs(previous.job),revisionInputs(job)) : [];
      const minor = (previous?.minor || 0) + Number(changes.length > 0);
      const version = job.draft.templateSource?.version;
      const take = previous && !changes.length ? previous.take + 1 : 1;
      const label = version ? `v${version}${minor ? '.' + minor : ''}` : '—';
      const revision = {version,minor,take,label,takeLabel:`${label} · t${take}`,changes:changes.length ? changes : previous?.changes || []};
      revisions.set(job.id,revision);
      versions.set(key,{job,minor,take,changes:revision.changes});
    }
  }
  return revisions;
}

export function sortPromptGenerationSections(prompts, key = 'title', direction = 1) {
  const order = ['Running','Error','Failed review','Need review','Succeeded'];
  return sortGenerationPrompts(prompts,key,direction).sort((a,b) => order.indexOf(promptGenerationSummary(a).label) - order.indexOf(promptGenerationSummary(b).label));
}

export function recentPromptGenerations(jobs, limit = 20) {
  return promptsInGeneration(jobs).map(prompt => ({ ...prompt, recent: [prompt.current,...prompt.previous].slice(0,limit) }));
}
export function promptTakeSummary(job, jobs) {
  const group = promptsInGeneration(jobs).find(p => [p.current,...p.previous].some(j => j.id === job.id));
  const ordered = group ? [...group.previous].reverse().concat(group.current) : [job];
  const index = ordered.findIndex(j => j.id === job.id), previous = ordered.slice(0,index);
  return { number:index+1, reviewFailed:previous.filter(j=>j.overallReview === 'fail').length,
    errors:previous.filter(j=>generationErrorMessage(j)).length };
}
export function generationErrorMessage(job) {
  if (!job) return '';
  return job.error || (!job.assetId && job.autoRetryError) || (['failed','expired','cancelled','submission_unknown'].includes(job.status) ? `Generation ${job.status.replaceAll('_',' ')}. No further error details were recorded.` : '');
}

export function takeInspectionState(job) { return JSON.stringify([job.status,job.assetId || '',job.error || '']); }
export function promptNeedsInspection(jobs,prompt) {
  const promptJobs = jobsForPrompt(jobs,prompt);
  const latest = latestSubmissionTakeIds(promptJobs);
  return promptJobs.filter(job => latest.has(job.id)).some(job=>{
    const terminal=Boolean(job.assetId || job.error || ['failed','cancelled','expired','submission_unknown'].includes(job.status));
    if(!terminal)return false;
    if(job.inspectedState===takeInspectionState(job))return false;
    return !(job.assetId && job.watchedAt);
  });
}
