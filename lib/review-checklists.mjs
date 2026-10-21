import { createHash } from 'node:crypto';
import { criteriaFor, snapshotCriteria, validateCriteria } from '../public/reviews.mjs';
export function projectReviewCriteria(project) {
  if (Object.hasOwn(project, 'reviewCriteria')) return validateCriteria(project.reviewCriteria);
  // Existing projects start from their most recently saved checklist, once.
  const legacy = [...(project.templates || [])].filter(t => t.draft.reviewCriteria?.length)
    .sort((a,b) => (b.createdAt || '').localeCompare(a.createdAt || '') || b.version - a.version)[0];
  return validateCriteria(legacy?.draft.reviewCriteria || project.draft?.reviewCriteria || []);
}
export function previewReviewChecklist(project, input = {}) {
  const criteria = projectReviewCriteria(project);
  if (!criteria.length) throw Object.assign(new Error('Add criteria to the project checklist first.'), { status: 400 });
  const items = project.jobs.map(job => {
    const existing = criteriaFor(job), ids = new Set(existing.map(c => c.id));
    const added = snapshotCriteria(criteria, job.draft).filter(c => !ids.has(c.id));
    return { jobId: job.id, title: job.draft.title, added, criteria: [...existing, ...added] };
  }).filter(item => item.added.length);
  const previewToken = createHash('sha256').update(JSON.stringify({ projectId: project.id, criteria, items })).digest('hex');
  return { items, previewToken };
}
