export const models = [
  { id: 'dreamina-seedance-2-0-260128', name: 'Seedance 2.0', maxDuration: 15, references: 9 },
  { id: 'dreamina-seedance-2-0-fast-260128', name: 'Seedance 2.0 Fast', maxDuration: 15, references: 9 },
  { id: 'seedance-1-5-pro-251215', name: 'Seedance 1.5 Pro', maxDuration: 12, references: 1 },
];
export const providers = [
  { id: 'modelark', name: 'ModelArk', models },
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
  const provider = providers.find(item => item.id === d.provider);
  assert(provider, 'Choose a supported video service.');
  const model = provider.models.find(item => item.id === d.model);
  assert(model, 'Choose a model supported by this video service.');
  assert(typeof d.title === 'string' && d.title.length <= 160, 'Shot title is too long.');
  assert(typeof d.prompt === 'string' && d.prompt.length <= 10000, 'Prompt must be under 10,000 characters.');
  assert(Number.isInteger(d.duration) && d.duration >= 4 && d.duration <= model.maxDuration, `Duration must be 4–${model.maxDuration} seconds.`);
  assert(['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'].includes(d.ratio), 'Invalid aspect ratio.');
  assert(['480p', '720p'].includes(d.resolution), 'Invalid resolution.');
  assert(Number.isInteger(d.seed) && d.seed >= -1 && d.seed <= 4294967295, 'Seed must be -1 or a 32-bit unsigned integer.');
  assert(typeof d.audio === 'boolean', 'Invalid audio option.');
  assert(Array.isArray(d.references) && d.references.every(r => typeof r === 'string'), 'Invalid references.');
  assert(new Set(d.references).size === d.references.length && d.references.length <= model.references, `This model supports up to ${model.references} image reference(s).`);
  const entityRefs = d.entityRefs || [];
  assert(Array.isArray(entityRefs) && entityRefs.length <= 30 && entityRefs.every(r => typeof r.id === 'string' && Number.isInteger(r.version) && r.version > 0), 'Invalid entity versions.');
  const assetAliases = d.assetAliases || [];
  assert(Array.isArray(assetAliases) && assetAliases.length <= 30 && assetAliases.every(a => typeof a.id === 'string' && /^[a-z][a-z0-9_-]{0,47}$/.test(a.id) && typeof a.assetId === 'string'), 'Invalid asset aliases.');
  assert(new Set(assetAliases.map(a => a.id)).size === assetAliases.length, 'Asset alias IDs must be unique within this prompt.');
  assert(d.referenceMode === undefined || d.referenceMode === 'asset-aliases', 'Invalid reference mode.');
  assert(d.promptId === undefined || d.promptId === null || (typeof d.promptId === 'string' && /^[a-f0-9-]{36}$/.test(d.promptId)), 'Invalid named prompt.');
  if (d.referenceMode === 'asset-aliases') {
    d.references = [...new Set(assetAliases.map(a => a.assetId))];
    assert(d.references.length <= model.references, `This model supports up to ${model.references} image reference(s).`);
  }
  const sections = d.sections || [], referenceRoles = d.referenceRoles || [];
  assert(Array.isArray(sections) && sections.length <= 20 && sections.every(s => typeof s.id === 'string' && typeof s.title === 'string' && s.title.length <= 80 && typeof s.text === 'string' && s.text.length <= 10000), 'Invalid prompt sections.');
  assert(Array.isArray(referenceRoles) && referenceRoles.length <= 30 && referenceRoles.every(r => typeof r.referenceId === 'string' && /^[a-z][a-z0-9_-]{0,47}$/.test(r.referenceId) && !/^image\d+$/.test(r.referenceId) && typeof r.snippet === 'string' && r.snippet.length <= 5000 && typeof r.name === 'string' && r.name.length <= 100 && ['project', 'general'].includes(r.scope) && Array.isArray(r.assetIds) && r.assetIds.every(id => typeof id === 'string')), 'Invalid reference roles.');
  assert(new Set(referenceRoles.map(r => r.referenceId)).size === referenceRoles.length, 'Define each entity ID only once.');
  return { title: d.title.trim(), prompt: d.prompt, tags: cleanTags(d.tags), references: d.references, provider: d.provider, model: d.model, duration: d.duration, ratio: d.ratio, resolution: d.resolution, audio: d.audio, seed: d.seed, assetAliases, ...(d.referenceMode ? { referenceMode: d.referenceMode, promptId: d.promptId || null } : {}), entityRefs, entitySnapshots: d.entitySnapshots || [], sections, referenceRoles };
}
export async function createPayload(draft, assets, readAsset) {
  const d = validateDraft(draft);
  assert(d.prompt.trim() || d.sections.some(s => s.text.trim()) || d.referenceRoles.some(r => r.snippet.trim()), 'Write a prompt before generating.');
  const selected = d.references.map(id => {
    const asset = assets.find(a => a.id === id);
    assert(asset && asset.folder === 'approved' && asset.mime.startsWith('image/'), 'References must be approved images in this project.');
    assert(asset.size <= 10 * 1024 * 1024, 'Reference images must be 10 MB or smaller.');
    return asset;
  });
  // Mentions use stable asset IDs internally; provider receives ordered image labels.
  const definitions = d.referenceMode === 'asset-aliases' ? [] : d.referenceRoles.length ? d.referenceRoles : d.entitySnapshots;
  const preamble = definitions.map(e => `${e.referenceId}: ${e.snippet}`).join('\n\n');
  const scene = [d.prompt, ...d.sections.filter(s => s.text.trim()).map(s => s.title.trim() ? `${s.title}\n${s.text}` : s.text)].filter(Boolean).join('\n\n');
  const assembled = preamble ? `${d.referenceRoles.length ? 'REFERENCE ROLES\n' : ''}${preamble}\n\n${scene}` : scene;
  const aliased = d.referenceMode === 'asset-aliases' ? assembled.replace(/(^|[^a-z0-9_@])@([a-z][a-z0-9_-]*)/g, (_, prefix, id) => {
    const alias = d.assetAliases.find(a => a.id === id);
    assert(alias, `Attach an asset for @${id}, or change this mention.`);
    const index = selected.findIndex(a => a.id === alias.assetId);
    return prefix + (d.model.startsWith('seedance-1-5') ? selected[index].name : `image ${index + 1}`);
  }) : assembled;
  const prompt = aliased.replace(/@image(\d+)\b/gi, (_, number) => {
    const asset = selected[Number(number) - 1];
    assert(asset, `Attach an approved image for @image${number}.`);
    return d.model.startsWith('seedance-1-5') ? asset.name : `image ${number}`;
  }).replace(/@\[([^\]]+)\]\(([a-f0-9-]+)\)/g, (_, name, id) => {
    const index = selected.findIndex(a => a.id === id);
    assert(index >= 0, `Attach the approved image mentioned as ${name}.`);
    return d.model.startsWith('seedance-1-5') ? name : `image ${index + 1} (${name})`;
  });
  const expanded = definitions.reduce((text, e) => text.replace(new RegExp(`@${e.referenceId}(?![a-z0-9_-])`, 'g'), e.referenceId), prompt);
  const content = [{ type: 'text', text: expanded }];
  assert(content[0].text.length <= 10000, 'Combined entity snippets and prompt must be under 10,000 characters.');
  for (const asset of selected) content.push({ type: 'image_url', image_url: { url: `data:${asset.mime};base64,${(await readAsset(asset)).toString('base64')}` }, role: d.model.startsWith('seedance-1-5') ? 'first_frame' : 'reference_image' });
  const payload = { model: d.model, content, duration: d.duration, ratio: d.ratio, resolution: d.resolution, generate_audio: d.audio, seed: d.seed, watermark: false };
  assert(Buffer.byteLength(JSON.stringify(payload)) <= 64 * 1024 * 1024, 'The combined references exceed the current service’s 64 MB request limit. Use smaller images.');
  return payload;
}
