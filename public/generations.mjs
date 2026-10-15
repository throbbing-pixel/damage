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
