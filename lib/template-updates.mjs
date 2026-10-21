import { toggleOwnedSection } from '../public/prompt-state.mjs';
import { createHash } from 'node:crypto';
import { validateDraft, assert } from './domain.mjs';
import { resolvedPrompt } from '../public/variables.mjs';
const canonical = v => Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => [k, canonical(v[k])])) : v;
const same = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const sectionKey = s => s.templateSectionId || s.id;
const content = s => s && { title: s.title, text: s.text };
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// Three-way content merge. Reference media and generation settings always belong
// to the instance. Changed inherited text is detached, never written to elements.
export function mergeTemplateDraft(current, base, target, choices = {}, { reconcile = false } = {}) {
  let draft = structuredClone(current); const changes = [], conflicts = [];
  function merge(key, label, before, local, incoming) {
    if (same(local, incoming) || (!reconcile && same(before, incoming))) return local;
    const conflict = !same(local, before);
    const choice = choices[key];
    if (conflict) conflicts.push({ key, label, before, current: local, incoming, choice: choice || null });
    const take = !conflict || choice === 'template';
    changes.push({ key, label, before: local, after: take ? incoming : local, incoming, conflict, kept: !take });
    return take ? incoming : local;
  }
  const old = base.draft.sections || [], next = target.draft.sections || [];
  const localByKey = new Map(), claimed = new Set();
  for (const s of draft.sections || []) {
    let key = s.templateSectionId;
    if (!key) {
      const available = old.filter(o => !claimed.has(sectionKey(o)));
      for (const match of [o => o.id === s.id, o => same(content(o), content(s)), o => o.title && o.title === s.title]) {
        const candidates = available.filter(match);
        if (candidates.length === 1) { key = sectionKey(candidates[0]); break; }
      }
    }
    if (key && !claimed.has(key)) { localByKey.set(key, s); claimed.add(key); }
  }
  // Unidentifiable legacy sections require an explicit whole-content decision.
  const unmapped = old.filter(s => !localByKey.has(sectionKey(s)));
  const unmatched = (draft.sections || []).filter(s => ![...localByKey.values()].includes(s));
  if (unmapped.length && unmatched.length) {
    merge('legacy-sections', 'Sections with uncertain legacy ancestry', old.map(content), draft.sections.map(content), next.map(content));
    if (choices['legacy-sections'] === 'template') draft.sections = next.map(s => ({ ...structuredClone(s), id: crypto.randomUUID(), templateSectionId: sectionKey(s), elementLinked: false, elementBindingId: undefined, elementSectionId: undefined }));
  } else {
    const result = [...(draft.sections || [])];
    for (const s of old) {
      const key = sectionKey(s), local = localByKey.get(key), incoming = next.find(n => sectionKey(n) === key);
      if (!local) {
        if (incoming && (reconcile || !same(content(s), content(incoming)))) {
          const picked = merge('section:' + key, s.title || 'Removed section', content(s), null, content(incoming));
          if (picked) result.push({ ...structuredClone(incoming), ...picked, id: crypto.randomUUID(), templateSectionId: key, elementBindingId: undefined, elementLinked: false });
        }
        continue;
      }
      local.templateSectionId = key;
      if (!incoming) {
        const picked = merge('section:' + key, s.title || 'Remove section', content(s), content(local), null);
        if (!picked) result.splice(result.indexOf(local), 1);
      } else {
        for (const field of ['title', 'text']) {
          const picked = merge(`section:${key}:${field}`, `${s.title || 'Untitled section'} · ${field}`, s[field], local[field], incoming[field]);
          if (picked !== local[field]) { local[field] = picked; local.elementLinked = false; }
        }
      }
    }
    for (const s of next) if (!old.some(o => sectionKey(o) === sectionKey(s))) {
      result.push({ ...structuredClone(s), id: crypto.randomUUID(), templateSectionId: sectionKey(s), elementBindingId: undefined, elementSectionId: undefined, elementLinked: false });
      changes.push({ key: 'add:' + sectionKey(s), label: 'Add ' + (s.title || 'section'), before: null, after: content(s) });
    }
    const oldOrder = old.map(sectionKey).filter(k => localByKey.has(k) && next.some(n => sectionKey(n) === k));
    const currentOrder = result.filter(s => oldOrder.includes(s.templateSectionId)).map(s => s.templateSectionId);
    const targetOrder = next.map(sectionKey).filter(k => oldOrder.includes(k));
    const order = merge('section-order', 'Section order', oldOrder, currentOrder, targetOrder);
    if (!same(order, currentOrder) || next.some(s => !old.some(o => sectionKey(o) === sectionKey(s)))) {
      const desired = next.map(sectionKey);
      // Respect a kept local order; place additions after their template predecessor.
      const ordered = order.map(k => result.find(s => s.templateSectionId === k)).filter(Boolean);
      for (const s of result.filter(s => !ordered.includes(s))) {
        const index = desired.indexOf(s.templateSectionId);
        const predecessor = index > 0 ? ordered.findIndex(o => o.templateSectionId === desired[index - 1]) : -1;
        if (index === 0) ordered.unshift(s);
        else if (predecessor >= 0) ordered.splice(predecessor + 1, 0, s);
        else ordered.push(s);
      }
      draft.sections = ordered;
    } else draft.sections = result;
  }
  draft.prompt = merge('prompt', 'Prompt text', base.draft.prompt || '', current.prompt || '', target.draft.prompt || '');
  const definition = v => v && Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'value'));
  const names = [...new Set([...(current.variables || []), ...(base.draft.variables || []), ...(target.draft.variables || [])].map(v => v.name))];
  draft.variables = names.flatMap(name => {
    const before = base.draft.variables?.find(v => v.name === name), local = current.variables?.find(v => v.name === name), incoming = target.draft.variables?.find(v => v.name === name);
    const chosen = merge('variable:' + name, `Variable {${name}} (value preserved)`, definition(before) || null, definition(local) || null, definition(incoming) || null);
    return chosen ? [{ ...chosen, value: local ? local.value || local.defaultValue || '' : chosen.defaultValue || '' }] : [];
  });
  const oldIds = (base.draft.assetAliases || []).map(a => a.id), newIds = (target.draft.assetAliases || []).map(a => a.id);
  assert(same([...oldIds].sort(), [...newIds].sort()), 'Reference IDs were added or removed in this revision. Map those references manually before updating prompts.');
  if (!same(current.reviewCriteria || [], target.draft.reviewCriteria || [])) changes.push({ key: 'review-criteria', label: 'Review checklist', before: current.reviewCriteria || [], after: target.draft.reviewCriteria || [] });
  draft.reviewCriteria = structuredClone(target.draft.reviewCriteria || []);
  draft.templateSource = { templateId: target.templateId, versionId: target.id, version: target.version, name: target.name };
  delete draft.resolvedPrompt; delete draft.submittedPrompt;
  for (const s of draft.sections) {
    const previous = current.sections?.find(p => p.id === s.id);
    if (s.elementBindingId && previous && !same(content(s), content(previous))) draft = toggleOwnedSection(draft, s.id, false);
  }
  for (const s of current.sections || []) if (s.elementBindingId && !draft.sections.some(n => n.id === s.id)) {
    const alias = draft.assetAliases.find(a => a.bindingId === s.elementBindingId);
    if (!alias) continue;
    if (s.elementSectionKind === 'reference') alias.detachedReference = true;
    else alias.detachedSectionIds = [...new Set([...(alias.detachedSectionIds || []), s.elementSectionId || s.id])];
    alias.elementLinked = draft.sections.some(n => n.elementBindingId === alias.bindingId && n.elementLinked !== false);
    if (!alias.elementLinked) delete alias.elementSyncPending;
  }
  const clean = validateDraft(draft);
  const expandedPrompt = resolvedPrompt(clean);
  return { draft: clean, changes, conflicts, expandedPrompt };
}

export function previewTemplateUpdates(project, input) {
  assert(typeof input === 'object' && input && Array.isArray(input.items) && input.items.length > 0 && input.items.length <= 100, 'Select 1–100 prompts.');
  assert(input.activeOnly === undefined || typeof input.activeOnly === 'boolean', 'activeOnly must be true or false.');
  assert(input.allowRollback === undefined || typeof input.allowRollback === 'boolean', 'allowRollback must be true or false.');
  const target = project.templates?.find(v => v.id === input.templateVersionId && !v.deletedAt);
  assert(target, 'Template version not found.', 404);
  const seen = new Set(), items = [], errors = [], skipped = [];
  for (const item of input.items) {
    assert(item && typeof item.promptId === 'string' && !seen.has(item.promptId), 'Select each prompt once.'); seen.add(item.promptId);
    const prompt = project.prompts?.find(p => p.id === item.promptId && !p.deletedAt);
    assert(prompt, 'Prompt not found.', 404);
    assert(!input.activeOnly || !prompt.archivedAt, 'This prompt is archived. Only active prompts can be included.');
    try {
      const current = validateDraft(item.draft || prompt.draft || project.jobs?.find(j => j.draft.promptId === prompt.id)?.draft);
      const base = project.templates?.find(v => v.id === current.templateSource?.versionId);
      assert(base && base.templateId === target.templateId, 'This prompt does not descend from this template.');
      assert(base.id === target.id || base.version < target.version || input.allowRollback === true, 'Choose a newer template version, or explicitly allow returning to an older version.');
      const choices = item.choices || {};
      assert(Object.values(choices).every(c => ['keep', 'template'].includes(c)), 'Choose keep or template for each conflict.');
      // A rollback or reapplication must inspect all inherited content, including
      // local edits to fields unchanged between the two template versions.
      const merged = mergeTemplateDraft(current, base, target, choices, { reconcile: base.version >= target.version });
      if (base.id === target.id && !merged.changes.length) { skipped.push({ promptId: prompt.id, name: prompt.name, reason: 'already-current' }); continue; }
      items.push({ promptId: prompt.id, name: prompt.name, fromVersion: base.version, ...merged });
    } catch (error) { errors.push({ promptId: prompt.id, name: prompt.name, message: error.message }); }
  }
  const valid = !errors.length && items.every(i => i.conflicts.every(c => c.choice));
  return { valid, items, errors, skipped, previewToken: hash({ target, input: { ...input, dryRun: undefined, previewToken: undefined }, prompts: project.prompts, jobs: project.jobs?.map(j => [j.id, j.draft]) }) };
}
