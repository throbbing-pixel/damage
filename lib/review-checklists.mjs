import { createHash } from 'node:crypto';
import { criteriaFor, snapshotCriteria, validateCriteria, effectiveReview } from '../public/reviews.mjs';
export function projectReviewCriteria(project) {
  if (Object.hasOwn(project, 'reviewCriteria')) return validateCriteria(project.reviewCriteria);
  // Existing projects start from their most recently saved checklist, once.
  const legacy = [...(project.templates || [])].filter(t => t.draft.reviewCriteria?.length)
    .sort((a,b) => (b.createdAt || '').localeCompare(a.createdAt || '') || b.version - a.version)[0];
  return validateCriteria(legacy?.draft.reviewCriteria || project.draft?.reviewCriteria || []);
}
export function previewReviewChecklist(project, input = {}) {
  if (input.jobId !== undefined && (typeof input.jobId !== 'string' || !input.jobId)) throw Object.assign(new Error('Choose a generation.'), { status: 400 });
  if (input.jobId && !project.jobs.some(j => j.id === input.jobId)) throw Object.assign(new Error('Generation not found in this project.'), { status: 404 });
  const criteria = projectReviewCriteria(project);
  const refresh=input.refreshCriterionIds || [];
  if(!Array.isArray(refresh)||new Set(refresh).size!==refresh.length||!refresh.every(id=>criteria.some(c=>c.id===id)))throw Object.assign(new Error('Choose valid criteria to refresh.'),{status:400});
  if (!criteria.length) throw Object.assign(new Error('Add criteria to the project checklist first.'), { status: 400 });
  const items = project.jobs.filter(job => !input.jobId || job.id === input.jobId).map(job => {
    const existing = criteriaFor(job), ids = new Set(existing.map(c => c.id));
    const added = snapshotCriteria(criteria, job.draft).filter(c => !ids.has(c.id));
    const snapshots=snapshotCriteria(criteria,job.draft);
    const refreshed=existing.filter(c=>refresh.includes(c.id)&&JSON.stringify(c)!==JSON.stringify(snapshots.find(n=>n.id===c.id)));
    return { jobId: job.id, title: job.draft.title, added, refreshed, criteria: [...existing.map(c=>refresh.includes(c.id)?snapshots.find(n=>n.id===c.id):c), ...added] };
  }).filter(item => item.added.length || item.refreshed.length);
  const previewToken = createHash('sha256').update(JSON.stringify({ projectId: project.id, jobId: input.jobId || null, criteria, items })).digest('hex');
  return { items, previewToken };
}

export function applyReviewFailure(project, job, criterionId) {
  const criterion = projectReviewCriteria(project).find(c => c.id === criterionId) || criteriaFor(job).find(c => c.id === criterionId);
  if (!criterion?.failOverallOnFail || effectiveReview(job, criterionId).value !== 'fail') return false;
  job.overallReview = 'fail';
  job.overallReviewSource = 'checklist';
  job.overallReviewReason = criterion.name;
  job.overallReviewUpdatedAt = new Date().toISOString();
  return true;
}
