import { projectReviewCriteria } from './review-checklists.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { assert, validateDraft } from './domain.mjs';
import { instantiateTemplate, resolvedPrompt, variableNames, templateWithoutVariables } from '../public/variables.mjs';
import { validateReferenceInputs } from '../public/template-references.mjs';
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const canonical = value => Array.isArray(value) ? value.map(canonical) : object(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
const hash = value => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
export const batchSchema = {
  type: 'object', additionalProperties: false, required: ['batchKey', 'templateVersionId', 'items'],
  properties: {
    batchKey: { type: 'string', minLength: 1, maxLength: 120 }, templateVersionId: { type: 'string', format: 'uuid' },
    dryRun: { type: 'boolean', default: true }, previewToken: { type: 'string', pattern: '^[a-f0-9]{64}$' },
    items: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'object', additionalProperties: false, required: ['key', 'name', 'values', 'references'], properties: {
      key: { type: 'string', minLength: 1, maxLength: 120 }, name: { type: 'string', minLength: 1, maxLength: 160 },
      values: { type: 'object', additionalProperties: { type: 'string', maxLength: 2000 } },
      references: { type: 'object', additionalProperties: { type: 'string', maxLength: 300 }, description: 'Explicit key for every configurable @id: local:UUID, human:ID, element:UUID, or default. Fixed references cannot be overridden.' },
    } } },
  },
};
export const agentContract = {
  apiVersion: '1.0', name: 'DAMAGE agent API', basePath: '/api/agent/v1',
  endpoints: { discover: 'GET /api/agent/v1', projects: 'GET /api/agent/v1/projects', context: 'GET /api/agent/v1/projects/{projectId}', promptBatches: 'POST /api/agent/v1/projects/{projectId}/prompt-batches' },
  mediaImport: { endpoint: 'POST /api/projects/{projectId}/assets?name={filename}', body: 'Raw media bytes', contentType: 'image/png, image/jpeg, image/webp, video/mp4, video/webm, audio/wav or audio/mpeg', maxBytes: 104857600 },
  generationSubmission: { endpoint: 'POST /api/projects/{projectId}/job-batches', paid: true, countRange: [1,8], allActive: { count: 1, maxPrompts: 100, requiresExactPromptIds: true }, retries: { maxRetries: [0,5], defaultEnabled: false }, documentation: 'docs/AGENT_API.md#generation-batches-and-automatic-retries' },
  evaluators: { discover: 'GET /api/evaluators', pitch: 'POST /api/projects/{projectId}/jobs/{jobId}/analyze-pitch', runs: 'GET /api/projects/{projectId}/jobs/{jobId}/pitch-analyses', report: 'GET /api/projects/{projectId}/jobs/{jobId}/pitch-analyses/{analysisId}', documentation: 'docs/CHECKLIST_EVALUATORS.md' },
  reviews: { checklist: 'GET/PATCH /api/projects/{projectId}/review-checklist', backfillPreviewApply: 'POST /api/projects/{projectId}/review-checklists', read: 'GET /api/projects/{projectId}/jobs/{jobId}/review', update: 'PATCH /api/projects/{projectId}/jobs/{jobId}/review', overall: { endpoint: 'PATCH /api/projects/{projectId}/jobs/{jobId}', field: 'overallReview', values: ['pass', 'fail', null] }, types: ['binary', 'score'], states: ['unreviewed (null)', 'uncertain', 'pass / fail (binary)', '1-5 (score)'], documentation: 'docs/AGENT_API.md#generation-review-checklists' },
  promptBatchSchema: batchSchema,
  workflow: ['Read project context and choose an exact template version.', 'Map each item’s variables and configurable reference IDs explicitly.', 'POST with dryRun:true. Inspect errors, warnings, references and expanded text.', 'POST the identical plan with dryRun:false and the returned previewToken.', 'Retry with the same batchKey and plan to retrieve the original result.'],
  constraints: ['Localhost only; send Origin matching the server URL on POST.', 'Preview performs validation but never changes project/element data or uploads media.', 'Commit creates all prompt records together; it never submits video generations.', 'A batchKey cannot be reused with a different plan.', 'Do not edit project.json directly. Do not guess asset IDs or invent missing singer assets.'],
};
export function templateWarnings(version) {
  const note = version.draft.variables?.find(v => v.name === 'note' && v.type === 'list');
  if (!note) return [];
  const names = note.options.map(value => value.split(' ')[0]).filter(value => /^[A-G]#?\d$/.test(value));
  return (version.draft.sections || []).flatMap(s => names.filter(name => new RegExp(`(?<![A-Za-z0-9#])${name.replace('#', '\\#')}(?![A-Za-z0-9])`).test(s.text)).map(name => ({ code: 'literal_note', sectionId: s.id, sectionTitle: s.title, message: `Literal ${name} in this section may conflict with {note}. Correct it in a new template version before creating note variations.` })));
}
export function agentProjectContext(project, elements) {
  const referenced = new Set([project.draft, ...(project.templates || []).map(t => t.draft), ...(project.prompts || []).map(p => p.draft), ...(project.jobs || []).map(j => j.draft)].flatMap(d => (d?.assetAliases || []).map(a => a.elementId).filter(Boolean)));
  const scoped = elements.filter(e => e.projectId === project.id || (!e.projectId && e.asset?.source?.projectId === project.id) || referenced.has(e.id));
  const humanIds = new Map((project.humanAssetIds || []).map(id => [id, { id, key: 'human:' + id }]));
  for (const d of [project.draft, ...(project.templates || []).map(t => t.draft), ...(project.prompts || []).map(p => p.draft)]) for (const a of d?.assetAliases || []) if (a.source === 'human') humanIds.set(a.assetId, { id: a.assetId, name: a.name, mediaType: a.mediaType, key: 'human:' + a.assetId });
  return { apiVersion: '1.0', project: { id: project.id, name: project.name },
    reviewCriteria: projectReviewCriteria(project),
    promptGroups: structuredClone(project.promptGroups || []),
    prompts: (project.prompts || []).filter(p => !p.deletedAt).map(p => ({ id: p.id, name: p.name, archived: Boolean(p.archivedAt), archivedAt: p.archivedAt || null, templateSource: p.draft?.templateSource, agentSource: p.agentSource })),
    templates: (project.templates || []).filter(v => !v.deletedAt).map(v => ({ ...templateWithoutVariables(v), placeholders: variableNames(v.draft), warnings: templateWarnings(v) })),
    assets: project.assets.map(a => ({ id: a.id, name: a.name, mime: a.mime, size: a.size, hidden: Boolean(a.hidden), key: 'local:' + a.id })),
    elements: scoped.map(e => ({ id: e.id, name: e.name, referenceId: e.referenceId, versionId: e.versionId, configId: e.configId, hidden: Boolean(e.hidden), asset: e.asset ? { id: e.asset.id, name: e.asset.name, mime: e.asset.mime } : null, key: 'element:' + e.id })),
    realHuman: [...humanIds.values()],
  };
}
function validatePlan(input) {
  assert(object(input) && Object.keys(input).every(key => Object.hasOwn(batchSchema.properties, key)), 'Invalid batch fields.');
  assert(typeof input.batchKey === 'string' && input.batchKey.trim() && input.batchKey.length <= 120, 'Provide a stable batchKey (1–120 characters).');
  assert(typeof input.templateVersionId === 'string' && /^[a-f0-9-]{36}$/.test(input.templateVersionId), 'Choose an exact template version ID.');
  assert(input.dryRun === undefined || typeof input.dryRun === 'boolean', 'dryRun must be true or false.');
  assert(input.previewToken === undefined || (typeof input.previewToken === 'string' && /^[a-f0-9]{64}$/.test(input.previewToken)), 'Invalid preview token.');
  assert(Array.isArray(input.items) && input.items.length >= 1 && input.items.length <= 100, 'Provide 1–100 prompt items.');
  const keys = new Set(), names = new Set();
  for (const item of input.items) {
    assert(object(item) && Object.keys(item).every(key => ['key', 'name', 'values', 'references'].includes(key)), 'Invalid item fields.');
    assert(typeof item.key === 'string' && item.key.trim() && item.key.length <= 120 && !keys.has(item.key), 'Each item needs a unique key (1–120 characters).'); keys.add(item.key);
    assert(typeof item.name === 'string' && item.name.trim() && item.name.length <= 160 && !names.has(item.name.trim()), 'Each item needs a unique prompt name (1–160 characters).'); names.add(item.name.trim());
    assert(object(item.values) && Object.keys(item.values).length <= 50 && Object.values(item.values).every(v => typeof v === 'string' && v.length <= 2000), 'Item values must map variable names to text.');
    assert(object(item.references) && Object.keys(item.references).length <= 50 && Object.values(item.references).every(v => typeof v === 'string' && v.length <= 300), 'Item references must map @ids to asset keys.');
  }
}
export async function prepareAgentBatch(project, input, { resolveMedia, validatePayload }) {
  validatePlan(input);
  const requestHash = hash({ batchKey: input.batchKey, templateVersionId: input.templateVersionId, items: input.items });
  const existing = (project.agentBatches || []).find(batch => batch.key === input.batchKey);
  if (existing) {
    assert(existing.requestHash === requestHash, 'This batchKey was already used for a different plan. Choose a new batchKey.', 409);
    return { existing, requestHash };
  }
  const version = (project.templates || []).find(v => v.id === input.templateVersionId && !v.deletedAt);
  assert(version, 'Template version not found in this project.', 404);
  const slots = validateReferenceInputs(version.draft, version.referenceInputs), errors = [], drafts = [], previews = [];
  for (const item of input.items) {
    try {
      assert(!project.prompts?.some(p => !p.deletedAt && p.name === item.name.trim()), `A prompt named ${item.name.trim()} already exists. Choose a new name.`);
      assert(Object.keys(item.values).every(name => variableNames(version.draft).includes(name)), 'Unknown template variable.');
      assert(slots.every(slot => Object.hasOwn(item.references, slot.id)), 'Map every configurable reference explicitly; use default to keep a template default.');
      assert(Object.keys(item.references).every(id => slots.some(slot => slot.id === id)), 'Only configured references can be mapped.');
      const replacements = {};
      for (const [id, key] of Object.entries(item.references)) if (key !== 'default') replacements[id] = await resolveMedia(project, version.draft, key, false);
      const draft = validateDraft(instantiateTemplate(version, item.name.trim(), item.values, replacements));
      const payload = await validatePayload(draft, project);
      drafts.push(draft);
      previews.push({ key: item.key, name: draft.title, values: draft.variables.map(v => ({ name: v.name, value: v.value || v.defaultValue })), references: draft.assetAliases.map(a => ({ id: a.id, source: a.source || 'local', assetId: a.assetId, name: a.name, mediaType: a.mediaType, elementId: a.elementId, elementVersionId: a.elementVersionId, elementConfigId: a.elementConfigId })), expandedPrompt: resolvedPrompt(draft), submittedPrompt: payload.prompt || payload.content?.[0]?.text || '' });
    } catch (error) { errors.push({ key: item.key, name: item.name, message: error.status ? error.message : 'Could not validate this item.' }); }
  }
  const warnings = templateWarnings(version);
  const signatures = new Set(previews.map(p => hash(p.references.map(r => [r.id, r.source, r.assetId]))));
  if (previews.length > 1 && signatures.size < previews.length) warnings.push({ code: 'reused_references', message: 'Some items use identical reference mappings. Verify this is intentional when each singer should have distinct assets.' });
  return { requestHash, version, errors, drafts, previews, warnings, previewToken: errors.length ? undefined : hash({ version, requestHash, previews }) };
}
export function agentBatchResult(project, batch, replayed = false) {
  return { apiVersion: '1.0', dryRun: false, valid: true, replayed, batchId: batch.id, batchKey: batch.key, templateVersionId: batch.templateVersionId, prompts: batch.items.map(item => ({ key: item.key, id: item.promptId, name: project.prompts.find(p => p.id === item.promptId)?.name, deleted: Boolean(project.prompts.find(p => p.id === item.promptId)?.deletedAt) })) };
}
export function commitAgentBatch(project, input, prepared, drafts) {
  const batch = { id: randomUUID(), key: input.batchKey, requestHash: prepared.requestHash, templateVersionId: prepared.version.id, previewToken: prepared.previewToken, createdAt: new Date().toISOString(), items: [] };
  project.prompts ||= [];
  for (let i = 0; i < drafts.length; i++) {
    const id = randomUUID(), draft = drafts[i]; draft.promptId = id;
    project.prompts.push({ id, name: draft.title, createdAt: batch.createdAt, draft, agentSource: { batchId: batch.id, batchKey: batch.key, itemKey: input.items[i].key } });
    batch.items.push({ key: input.items[i].key, promptId: id });
  }
  project.agentBatches ||= []; project.agentBatches.push(batch);
  return agentBatchResult(project, batch);
}
