export function jobsForPrompt(jobs, prompt, { allProject = false } = {}) {
  if (allProject) return [...jobs];
  if (!prompt) return [];
  return jobs.filter(job => job.draft.promptId ? job.draft.promptId === prompt.promptId : job.draft.title === prompt.title);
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
export function takeIsDimmed(job, watchedThisVisit = new Set()) {
  return Boolean(job.error || ['failed', 'cancelled', 'expired', 'submission_unknown'].includes(job.status) || (job.watchedAt && !job.favorite && !watchedThisVisit.has(job.id)));
}
export function takeRetryStatus(job, jobs, pending = false) {
  if (pending) return 'Retrying';
  if (!job.retryJobId) return '';
  const retry = jobs.find(j => j.id === job.retryJobId);
  if (!retry || ['submitting', 'queued', 'running'].includes(retry.status)) return 'Retrying';
  if (retry.status === 'submission_unknown') return 'Retry unconfirmed';
  if (['failed', 'cancelled', 'expired'].includes(retry.status)) return 'Retry failed';
  return 'Retried';
}
