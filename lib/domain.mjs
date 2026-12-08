import { validateCriteria } from '../public/reviews.mjs';
import { composeNotebookSections } from '../public/prompt-state.mjs';
import { validateVariables, expandVariables } from '../public/variables.mjs';
export const models = [
  { id: 'dreamina-seedance-2-5-260628', name: 'Seedance 2.5', supportsDraft: true, maxDuration: 30, references: 50, imageReferences: 30, videoReferences: 10, audioReferences: 10, imageBytes: 30 * 1024 * 1024, resolutions: ['480p', '720p', '1080p'] },
  { id: 'dreamina-seedance-2-0-260128', name: 'Seedance 2.0', maxDuration: 15, references: 9 },
  { id: 'dreamina-seedance-2-0-fast-260128', name: 'Seedance 2.0 Fast', maxDuration: 15, references: 9 },
  { id: 'seedance-1-5-pro-251215', name: 'Seedance 1.5 Pro', maxDuration: 12, references: 1 },
];
export const providers = [
  { id: 'modelark', name: 'ModelArk', models },
  { id: 'higgsfield', name: 'Higgsfield', models: [{ ...models[0], id: 'bytedance/seedance-2.5', supportsDraft: false }] },
  { id: 'runway', name: 'Runway', models: [
    {id:'gen4.5',name:'Gen-4.5',minDuration:2,maxDuration:10,references:1,resolutions:['720p'],audio:false},
    {id:'gen4_turbo',name:'Gen-4 Turbo',durations:[5,10],maxDuration:10,references:1,resolutions:['720p'],audio:false},
    { ...models[0], id: 'seedance2_5', supportsDraft: false },
    {id:'kling_4',name:'Kling 4.0',minDuration:3,maxDuration:30,references:0,resolutions:['720p','1080p'],ratios:['16:9','9:16','1:1','21:9'],audio:true,audioRequired:true,supportsSeed:false},
  ] },
];
export const folders = ['inbox', 'approved', 'archived'];
export const defaultDraft = () => ({ title: '', prompt: '', tags: [], references: [], provider: providers[0].id, model: models[0].id, duration: 5, ratio: '16:9', resolution: '720p', audio: true, seed: -1 });
export function assert(condition, message, status = 400) {
  if (!condition) throw Object.assign(new Error(message), { status });
}
export function cleanTags(value) {
  assert(Array.isArray(value) && value.length <= 30, 'Use up to 30 tags.');
  return [...new Set(value.map(t => String(t).trim().replace(/^#/, '').toLowerCase()).filter(Boolean))].map(t => t.slice(0, 48));
}
export function validateDraft(value) {
  const d = { ...defaultDraft(), ...value };
  const variables = validateVariables(d.variables);
  const reviewCriteria = validateCriteria(d.reviewCriteria);
  const templateSource = d.templateSource;
  assert(!templateSource || (['templateId', 'versionId'].every(key => typeof templateSource[key] === 'string' && /^[a-f0-9-]{36}$/.test(templateSource[key])) && Number.isInteger(templateSource.version) && templateSource.version > 0 && typeof templateSource.name === 'string' && templateSource.name.length <= 160), 'Invalid prompt template version.');
  const provider = providers.find(item => item.id === d.provider);
  assert(provider, 'Choose a supported video service.');
  const model = provider.models.find(item => item.id === d.model);
  assert(model, 'Choose a model supported by this video service.');
  assert(typeof d.title === 'string' && d.title.length <= 160, 'Shot title is too long.');
  assert(typeof d.prompt === 'string' && d.prompt.length <= 10000, 'Prompt must be under 10,000 characters.');
  assert(Number.isInteger(d.duration) && d.duration >= (model.minDuration || 4) && d.duration <= model.maxDuration, `Duration must be ${model.minDuration || 4}–${model.maxDuration} seconds.`);
  assert(!model.durations || model.durations.includes(d.duration), 'Choose a supported duration for this model.');
  assert(model.audio !== false || d.audio === false, 'This Runway model generates silent video. Turn off audio.');
  assert(!model.audioRequired || d.audio === true, 'Kling 4.0 always generates audio. Turn on audio.');
  assert(['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'].includes(d.ratio), 'Invalid aspect ratio.');
  assert(!model.ratios || model.ratios.includes(d.ratio), 'Choose an aspect ratio supported by this model.');
  assert((model.resolutions || ['480p', '720p']).includes(d.resolution), 'Invalid resolution.');
  assert(d.seedMode === undefined || ['random','provider-random','sequence','fixed'].includes(d.seedMode), 'Invalid seed mode.');
  assert(!['sequence','fixed'].includes(d.seedMode) || d.seed >= 0, 'A fixed or sequence seed must be zero or greater.');
  assert(Number.isInteger(d.seed) && d.seed >= -1 && d.seed <= 4294967295, 'Seed must be -1 or a 32-bit unsigned integer.');
  assert(model.supportsSeed !== false || d.seed === -1, 'This model does not expose seed selection. Use -1.');
  assert(d.provider !== 'higgsfield' || d.seed === -1, 'Higgsfield Seedance 2.5 does not expose a seed setting. Use -1.');
  assert(typeof d.audio === 'boolean', 'Invalid audio option.');
  assert(d.draftMode === undefined || typeof d.draftMode === 'boolean', 'Invalid draft mode.');
  assert(!d.draftMode || (model.supportsDraft && d.resolution === '480p'), 'Draft mode requires Seedance 2.5 at 480p.');
  assert(Array.isArray(d.references) && d.references.every(r => typeof r === 'string'), 'Invalid references.');
  assert(new Set(d.references).size === d.references.length && d.references.length <= model.references, `This model supports up to ${model.references} reference asset(s).`);
  const entityRefs = d.entityRefs || [];
  assert(Array.isArray(entityRefs) && entityRefs.length <= 30 && entityRefs.every(r => typeof r.id === 'string' && Number.isInteger(r.version) && r.version > 0), 'Invalid entity versions.');
  const assetAliases = d.assetAliases || [];
  assert(Array.isArray(assetAliases) && assetAliases.length <= 50 && assetAliases.every(a => typeof a.id === 'string' && /^[a-z][a-z0-9_-]{0,47}$/.test(a.id) && typeof a.assetId === 'string' && (a.source === undefined || ['local', 'human', 'element'].includes(a.source)) && (a.sourceProjectId === undefined || /^[a-f0-9-]{36}$/.test(a.sourceProjectId)) && (a.source !== 'human' || ['Image', 'Video', 'Audio'].includes(a.mediaType)) && (a.source !== 'element' || (/^[a-f0-9-]{36}$/.test(a.elementId || '') && /^[a-f0-9-]{36}$/.test(a.elementVersionId || '')))), 'Invalid asset aliases.');
  assert(new Set(assetAliases.map(a => a.id)).size === assetAliases.length, 'Asset alias IDs must be unique within this prompt.');
  assert(d.referenceMode === undefined || d.referenceMode === 'asset-aliases', 'Invalid reference mode.');
  assert(d.promptId === undefined || d.promptId === null || (typeof d.promptId === 'string' && /^[a-f0-9-]{36}$/.test(d.promptId)), 'Invalid named prompt.');
  if (d.referenceMode === 'asset-aliases') {
    d.references = [...new Set(assetAliases.filter(a => a.assetId).map(a => a.assetId))];
    assert(d.references.length <= model.references, `This model supports up to ${model.references} reference asset(s).`);
  }
  const sections = d.sections || [], referenceRoles = d.referenceRoles || [];
  assert(Array.isArray(sections) && sections.length <= 20 && sections.every(s => typeof s.id === 'string' && typeof s.title === 'string' && s.title.length <= 80 && typeof s.text === 'string' && s.text.length <= 10000), 'Invalid prompt sections.');
  assert(Array.isArray(referenceRoles) && referenceRoles.length <= 30 && referenceRoles.every(r => typeof r.referenceId === 'string' && /^[a-z][a-z0-9_-]{0,47}$/.test(r.referenceId) && !/^image\d+$/.test(r.referenceId) && typeof r.snippet === 'string' && r.snippet.length <= 5000 && typeof r.name === 'string' && r.name.length <= 100 && ['project', 'general'].includes(r.scope) && Array.isArray(r.assetIds) && r.assetIds.every(id => typeof id === 'string')), 'Invalid reference roles.');
  assert(new Set(referenceRoles.map(r => r.referenceId)).size === referenceRoles.length, 'Define each entity ID only once.');
  return { title: d.title.trim(), prompt: d.prompt, tags: cleanTags(d.tags), references: d.references, provider: d.provider, model: d.model, duration: d.duration, ratio: d.ratio, resolution: d.resolution, audio: d.audio, seed: d.seed, ...(d.seedMode ? { seedMode: d.seedMode } : {}), draftMode: Boolean(d.draftMode), assetAliases, ...(d.referenceMode ? { referenceMode: d.referenceMode, promptId: d.promptId || null } : {}), entityRefs, entitySnapshots: d.entitySnapshots || [], elementSnapshots: d.elementSnapshots || [], sections, referenceRoles, variables, reviewCriteria, ...(templateSource ? { templateSource } : {}) };
}
export async function createPayload(draft, assets, readAsset) {
  const d = expandVariables(validateDraft(draft)), model = providers.find(p => p.id === d.provider).models.find(m => m.id === d.model);
  assert(d.prompt.trim() || d.sections.some(s => s.text.trim()) || d.referenceRoles.some(r => r.snippet.trim()), 'Write a prompt before generating.');
  assert(!d.assetAliases.some(a => !a.assetId && !(a.source === 'element' && a.bindingId && d.sections.some(s => s.elementBindingId === a.bindingId && s.text.trim()))), 'Assign an asset to each element or remove empty elements before generating.');
  const selected = d.references.map(id => {
    const asset = assets.find(a => a.id === id);
    assert(!asset?.mime.startsWith('video/') || asset.uri, 'Local video references need a hosted URL or BytePlus asset ID before generation. Use an authorized video from the Real Human library for now.');
    assert(asset && (d.referenceMode === 'asset-aliases' ? asset.uri || asset.mime.startsWith('image/') : asset.folder === 'approved' && asset.mime.startsWith('image/')), 'References must be approved images for legacy prompts, or available image assets or active Real Human assets.');
    assert(!asset.uri || !d.model.startsWith('seedance-1-5'), 'Hosted references and Real Human assets require Seedance 2.0 or newer.');
    assert(!asset.mime.startsWith('image/') || asset.size <= (model.imageBytes || 10 * 1024 * 1024), `Reference images must be ${(model.imageBytes || 10 * 1024 * 1024) / 1024 / 1024} MB or smaller.`);
    return asset;
  });
  for (const [type, limit] of [['image', model.imageReferences || model.references], ['video', model.videoReferences || 3], ['audio', model.audioReferences || 3]]) assert(selected.filter(a => a.mime.startsWith(type + '/')).length <= limit, `Use up to ${limit} ${type} references with ${model.name}.`);
  const labelFor = index => { const asset = selected[index], type = asset.mime.split('/')[0]; return `@${type[0].toUpperCase() + type.slice(1)} ${selected.slice(0, index + 1).filter(a => a.mime.startsWith(type + '/')).length}`; };
  // Mentions use stable asset IDs internally; provider receives ordered image labels.
  const definitions = d.referenceMode === 'asset-aliases' ? [] : d.referenceRoles.length ? d.referenceRoles : d.entitySnapshots;
  const preamble = definitions.map(e => `${e.referenceId}: ${e.snippet}`).join('\n\n');
  const scene = [d.prompt, ...composeNotebookSections(d.sections)].filter(Boolean).join('\n\n');
  const assembled = preamble ? `${d.referenceRoles.length ? 'REFERENCE ROLES\n' : ''}${preamble}\n\n${scene}` : scene;
  const aliased = d.referenceMode === 'asset-aliases' ? assembled.replace(/(^|[^a-z0-9_@])@([a-z][a-z0-9_-]*)/g, (_, prefix, id) => {
    const alias = d.assetAliases.find(a => a.id === id);
    assert(alias, `Attach an asset for @${id}, or change this mention.`);
    assert(alias.assetId, `@${id} is a text-only element, not a media reference. Refer to its content as ordinary text.`);
    const index = selected.findIndex(a => a.id === alias.assetId);
    return prefix + (d.model.startsWith('seedance-1-5') ? selected[index].name : labelFor(index));
  }) : assembled;
  const prompt = aliased.replace(/@image(\d+)\b/gi, (_, number) => {
    const asset = selected[Number(number) - 1];
    assert(asset, `Attach an approved image for @image${number}.`);
    return d.model.startsWith('seedance-1-5') ? asset.name : `@Image ${number}`;
  }).replace(/@\[([^\]]+)\]\(([a-f0-9-]+)\)/g, (_, name, id) => {
    const index = selected.findIndex(a => a.id === id);
    assert(index >= 0, `Attach the approved image mentioned as ${name}.`);
    return d.model.startsWith('seedance-1-5') ? name : `@Image ${index + 1} (${name})`;
  });
  const expanded = definitions.reduce((text, e) => text.replace(new RegExp(`@${e.referenceId}(?![a-z0-9_-])`, 'g'), e.referenceId), prompt);
  const content = [{ type: 'text', text: expanded }];
  assert(content[0].text.length <= 10000, 'Combined entity snippets and prompt must be under 10,000 characters.');
  for (const asset of selected) { const type = asset.mime.split('/')[0], key = type + '_url'; content.push({ type: key, [key]: { url: asset.uri || `data:${asset.mime};base64,${(await readAsset(asset)).toString('base64')}` }, role: d.model.startsWith('seedance-1-5') ? 'first_frame' : 'reference_' + type }); }
  const payload = { model: d.model, content, duration: d.duration, ratio: d.ratio, resolution: d.resolution, generate_audio: d.audio, seed: d.seed, watermark: false, ...(d.draftMode ? { draft: true } : {}) };
  assert(Buffer.byteLength(JSON.stringify(payload)) <= 64 * 1024 * 1024, 'The combined references exceed the current service’s 64 MB request limit. Use smaller images.');
  return payload;
}
