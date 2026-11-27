import { composeNotebookSections } from './prompt-state.mjs';
import { applyTemplateReferences } from './template-references.mjs';

const pattern = () => /(?<!\{)\{([a-zA-Z][a-zA-Z0-9_-]{0,47})\}(?!\})/g;
const fail = message => { throw Object.assign(new Error(message), { status: 400 }); };
export function variableNames(draft) {
  return [...new Set([draft.prompt || '', ...(draft.sections || []).flatMap(s => [s.title, s.text]), ...(draft.referenceRoles || []).map(r => r.snippet)].flatMap(text => [...text.matchAll(pattern())].map(m => m[1])))];
}
export function validateVariables(input = []) {
  if (!Array.isArray(input) || input.length > 50) fail('Use up to 50 prompt variables.');
  const names = new Set();
  return input.map(v => {
    if (!v || typeof v.name !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/.test(v.name) || names.has(v.name)) fail('Variable names must be unique and start with a letter.');
    names.add(v.name);
    if (!['text', 'list', 'number'].includes(v.type) || typeof v.required !== 'boolean') fail('Invalid variable definition.');
    if (![v.value, v.defaultValue].every(x => x === undefined || (typeof x === 'string' && x.length <= 2000))) fail('Variable values must be text up to 2,000 characters.');
    const clean = { name: v.name, type: v.type, required: v.required, value: v.value ?? '', defaultValue: v.defaultValue ?? '' };
    if (v.type === 'list') {
      if (!Array.isArray(v.options) || !v.options.length || v.options.length > 100 || !v.options.every(s => typeof s === 'string' && s.trim() && s.length <= 2000)) fail('Add 1–100 choices, one per line.');
      clean.options = [...new Set(v.options.map(s => s.trim()))];
    }
    if (v.type === 'number') {
      if (![v.min, v.max, v.step].every(Number.isFinite) || v.min > v.max || v.step <= 0) fail('Enter a valid minimum, maximum and positive step.');
      Object.assign(clean, { min: v.min, max: v.max, step: v.step });
    }
    for (const value of [clean.value, clean.defaultValue]) validateValue(clean, value, false);
    return clean;
  });
}
function validateValue(v, value, required) {
  if (!value.trim()) { if (required && v.required) fail(`Choose a value for {${v.name}}.`); return; }
  if (v.type === 'list' && !v.options.includes(value)) fail(`Choose a listed value for {${v.name}}.`);
  if (v.type === 'number') {
    const n = Number(value), steps = (n - v.min) / v.step;
    if (!Number.isFinite(n) || n < v.min || n > v.max || Math.abs(steps - Math.round(steps)) > 1e-7) fail(`{${v.name}} must be ${v.min}–${v.max} in steps of ${v.step}.`);
  }
}
export function expandVariables(draft) {
  const variables = validateVariables(draft.variables), values = new Map();
  for (const name of variableNames(draft)) if (!variables.some(v => v.name === name)) fail(`Create the variable {${name}} before generating.`);
  for (const v of variables) {
    const value = v.value || v.defaultValue;
    validateValue(v, value, true); values.set(v.name, value);
  }
  const expand = text => text.replace(pattern(), (_, name) => values.get(name) ?? '');
  const next = structuredClone(draft);
  next.prompt = expand(next.prompt || '');
  next.sections = (next.sections || []).map(s => ({ ...s, title: expand(s.title), text: expand(s.text) }));
  next.referenceRoles = (next.referenceRoles || []).map(r => ({ ...r, snippet: expand(r.snippet) }));
  return next;
}
export function resolvedPrompt(draft) {
  const d = expandVariables(draft);
  return [d.prompt, ...composeNotebookSections(d.sections)].filter(Boolean).join('\n\n');
}
export function instantiateTemplate(version, title, values = {}, references = {}) {
  const draft = applyTemplateReferences(version, references);
  draft.title = title; draft.promptId = null; draft.reviewCriteria = [];
  // A template supplies placeholders, never definitions, defaults or values.
  draft.variables = validateVariables(variableNames(draft).map(name => ({ name, type: 'text', required: true, value: values[name] ?? '', defaultValue: '' })));
  expandVariables(draft);
  const sectionIds = new Map((draft.sections || []).map(s => [s.id, crypto.randomUUID()]));
  const bindingIds = new Map((draft.assetAliases || []).filter(a => a.bindingId).map(a => [a.bindingId, crypto.randomUUID()]));
  draft.sections = (draft.sections || []).map(s => ({ ...s, templateSectionId: s.templateSectionId || s.id, id: sectionIds.get(s.id), ...(s.elementBindingId ? { elementBindingId: bindingIds.get(s.elementBindingId) } : {}) }));
  draft.assetAliases = (draft.assetAliases || []).map(a => ({ ...a, ...(a.bindingId ? { bindingId: bindingIds.get(a.bindingId) } : {}), ...(a.referenceSectionId ? { referenceSectionId: sectionIds.get(a.referenceSectionId) } : {}) }));
  draft.templateSource = { templateId: version.templateId, versionId: version.id, version: version.version, name: version.name };
  delete draft.resolvedPrompt; delete draft.submittedPrompt;
  return draft;
}

// Legacy template versions remain on disk for historical evidence, but their
// variable data is never exposed as configuration for new prompts.
export function templateWithoutVariables(version) {
  const copy = structuredClone(version);
  delete copy.draft.variables;
  return copy;
}

export function variableTooltip(draft, name) {
  const variable = draft?.variables?.find(v => v.name === name);
  if (!variable) return `{${name}}: Not defined in this prompt.`;
  const value = variable.value || variable.defaultValue;
  return `{${name}}: ${value || 'No value set.'}`;
}
