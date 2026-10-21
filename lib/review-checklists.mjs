import { createHash } from 'node:crypto';
import { criteriaFor, snapshotCriteria, validateCriteria } from '../public/reviews.mjs';
export function previewReviewChecklist(project, input) {
  const version = (project.templates || []).find(t => t.id === input.templateVersionId && !t.deletedAt);
  if (!version) throw Object.assign(new Error('Template version not found.'), { status: 404 });
  const criteria = validateCriteria(version.draft.reviewCriteria || []);
  if (!criteria.length) throw Object.assign(new Error('Add criteria to this template first.'), { status: 400 });
  const jobs = project.jobs.filter(j => j.draft.templateSource?.templateId === version.templateId);
  const items = jobs.map(job => {
    const existing = criteriaFor(job), ids = new Set(existing.map(c => c.id));
    const added = snapshotCriteria(criteria, job.draft).filter(c => !ids.has(c.id));
    return { jobId: job.id, title: job.draft.title, added, criteria: [...existing, ...added] };
  }).filter(item => item.added.length);
  const previewToken = createHash('sha256').update(JSON.stringify({ projectId: project.id, templateVersionId: version.id, criteria, items })).digest('hex');
  return { templateVersionId: version.id, templateName: version.name, items, previewToken };
}
