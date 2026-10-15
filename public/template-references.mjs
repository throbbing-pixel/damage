const fail = message => { throw Object.assign(new Error(message), { status: 400 }); };
export function validateReferenceInputs(draft, inputs = []) {
  if (!Array.isArray(inputs) || inputs.length > 50) fail('Choose up to 50 configurable references.');
  const seen = new Set();
  return inputs.map(input => {
    if (!input || typeof input.id !== 'string' || seen.has(input.id) || !draft.assetAliases?.some(a => a.id === input.id)) fail('Choose each configurable reference once from this prompt.');
    seen.add(input.id);
    return { id: input.id, defaultReference: input.defaultReference ? structuredClone(input.defaultReference) : null };
  });
}
// Swap only media. Existing element-owned text becomes prompt-local so editing it
// cannot accidentally overwrite the source element after choosing another asset.
export function replaceTemplateReference(draft, id, replacement) {
  const next = structuredClone(draft), alias = next.assetAliases.find(a => a.id === id);
  if (!alias) fail('Template reference no longer exists.');
  if (alias.source === replacement.source && alias.assetId === replacement.assetId && alias.elementVersionId === replacement.elementVersionId) return next;
  for (const section of next.sections || []) if (alias.bindingId && section.elementBindingId === alias.bindingId) {
    delete section.elementBindingId; delete section.elementSectionId; delete section.elementLinked;
  }
  const fresh = { ...structuredClone(replacement), id };
  if (fresh.source === 'element') { fresh.bindingId = crypto.randomUUID(); fresh.elementLinked = false; }
  next.assetAliases = next.assetAliases.map(a => a === alias ? fresh : a);
  next.references = [...new Set(next.assetAliases.filter(a => a.assetId).map(a => a.assetId))];
  // Snapshots are rebuilt from the actual selected bindings at generation time.
  next.elementSnapshots = [];
  return next;
}
export function applyTemplateReferences(version, selections = {}) {
  const inputs = validateReferenceInputs(version.draft, version.referenceInputs);
  if (!selections || typeof selections !== 'object' || Array.isArray(selections) || Object.keys(selections).some(id => !inputs.some(input => input.id === id))) fail('Only configured template references can be changed.');
  let draft = structuredClone(version.draft);
  for (const input of inputs) {
    const chosen = Object.hasOwn(selections, input.id) ? selections[input.id] : input.defaultReference;
    if (chosen) draft = replaceTemplateReference(draft, input.id, chosen);
  }
  const elements = draft.assetAliases.filter(a => a.elementId).map(a => a.elementId);
  if (new Set(elements).size !== elements.length) fail('The same element cannot be selected for multiple references.');
  return draft;
}
