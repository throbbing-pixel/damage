import { randomUUID } from 'node:crypto';
import { assert } from './domain.mjs';

export function projectCheckpoint(source, { name, cutoff, promptIds }) {
  assert(typeof name === 'string' && name.trim() && name.length <= 100, 'Name the checkpoint copy.');
  assert(typeof cutoff === 'string' && Number.isFinite(Date.parse(cutoff)), 'Provide a checkpoint date.');
  assert(Array.isArray(promptIds) && promptIds.length && new Set(promptIds).size === promptIds.length, 'Select unique prompt IDs.');
  const prompts = promptIds.map(id => source.prompts?.find(p => p.id === id && !p.deletedAt));
  assert(prompts.every(Boolean), 'A selected prompt is not in this project.', 404);
  const selected = new Set(promptIds), before = date => date && Date.parse(date) <= Date.parse(cutoff);
  const jobs = source.jobs.filter(j => selected.has(j.draft?.promptId) && before(j.createdAt));
  assert(jobs.every(j => ['succeeded','failed','cancelled','expired'].includes(j.status)), 'Checkpoint history contains unfinished generations.');
  const latest = id => jobs.filter(j => j.draft.promptId === id).sort((a,b) => b.createdAt.localeCompare(a.createdAt) || (b.batchIndex || 0) - (a.batchIndex || 0))[0];
  assert(prompts.every(p => latest(p.id)), 'Every selected prompt needs a generation before the checkpoint.');
  // Element-backed copies need independent element identities before editable cloning.
  assert(jobs.every(j => !(j.draft.assetAliases || []).some(a => a.elementId) && !j.draft.entityRefs?.length), 'This checkpoint contains linked elements; independent element copying is required.');
  const id = randomUUID(), now = new Date().toISOString();
  const generated = new Set(source.jobs.map(j => j.assetId).filter(Boolean));
  const retained = new Set(jobs.map(j => j.assetId).filter(Boolean));
  const inputs = new Set(jobs.flatMap(j => [...(j.draft.references || []), ...(j.draft.assetAliases || []).map(a => a.assetId)]));
  const value = {
    id, name:name.trim(), createdAt:now, assets:source.assets.filter(a => a.generation || generated.has(a.id) ? retained.has(a.id) : before(a.createdAt) || inputs.has(a.id)), shots:[], jobs,
    prompts:prompts.map(p => {
      const job = latest(p.id), draft = structuredClone(job.draft);
      // Preserve familiar character names while respecting historical note assignments.
      const note = (draft.variables || []).find(v => v.name === 'note');
      const pitch = /^([A-G][#b]?\d)/.exec(note?.value || note?.defaultValue || '')?.[1];
      const title = pitch ? p.name.replace(/^[A-G][#b]?\d/, pitch) : p.name;
      draft.title = title;
      return {id:p.id,name:title,draft,createdAt:p.createdAt,updatedAt:now,checkpointJobId:job.id};
    }),
    templates:(source.templates || []).filter(t => before(t.createdAt) || jobs.some(j => j.draft.templateSource?.versionId === t.id)),
    promptRevisions:(source.promptRevisions || []).filter(r => selected.has(r.promptId) && before(r.createdAt)),
    ...(source.reviewCriteria ? {reviewCriteria:source.reviewCriteria} : {}),
    ...(source.humanAssetIds ? {humanAssetIds:source.humanAssetIds} : {}),
    ...(source.hiddenHumanAssets ? {hiddenHumanAssets:source.hiddenHumanAssets} : {}),
    checkpointSource:{projectId:source.id,cutoff,promptIds,createdAt:now}
  };
  value.draft = structuredClone(value.prompts[0].draft);
  // IDs inside a project remain stable; only project ownership and local URLs change.
  const rewrite = v => typeof v === 'string' ? v === source.id ? id : v.replaceAll('/api/projects/'+source.id+'/', '/api/projects/'+id+'/') : Array.isArray(v) ? v.map(rewrite) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k,x])=>[k,rewrite(x)])) : v;
  const copy = rewrite(structuredClone(value));
  copy.checkpointSource.projectId = source.id;
  // A historical copy must never revive paid automatic retries.
  for (const job of copy.jobs) {
    if (job.retryPolicy) job.retryPolicy.maxRetries = 0;
    // Usage belongs to the original request. A checkpoint cannot sync it as a new charge.
    if (job.cost?.tagProject) job.cost.tagProject = source.jobs.find(j=>j.id===job.id).cost.tagProject;
  }
  return copy;
}
