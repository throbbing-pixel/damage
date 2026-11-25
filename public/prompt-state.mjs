export const aliasPattern = /^[a-z][a-z0-9_-]{0,47}$/;
export function replaceAlias(text, from, to) {
  return text.replace(new RegExp(`(^|[^a-z0-9_@])@${from}(?![a-z0-9_-])`, 'g'), (_, prefix) => prefix + '@' + to);
}
export function renameAlias(draft, from, to) {
  if (!aliasPattern.test(to)) throw new Error('Use lowercase letters, numbers, hyphens or underscores, starting with a letter.');
  if (draft.assetAliases.some(a => a.id === to && a.id !== from)) throw new Error('That ID is already attached to this prompt.');
  const next = structuredClone(draft), alias = next.assetAliases.find(a => a.id === from);
  if (!alias) throw new Error('Asset alias not found.');
  alias.id = to;
  if (alias.injectedSnippet) alias.injectedSnippet = replaceAlias(alias.injectedSnippet, from, to);
  next.prompt = replaceAlias(next.prompt || '', from, to);
  next.sections = next.sections.map(s => ({ ...s, title: replaceAlias(s.title, from, to), text: replaceAlias(s.text, from, to) }));
  return next;
}
export function fingerprint(draft) {
  const { title, prompt, sections, assetAliases, tags, provider, model, duration, ratio, resolution, audio, seed, seedMode, draftMode } = draft;
  return JSON.stringify({ title, prompt, sections, assetAliases, tags, provider, model, duration, ratio, resolution, audio, seed, seedMode, draftMode: Boolean(draftMode), variables: draft.variables || [], reviewCriteria: draft.reviewCriteria || [], templateSource: draft.templateSource || null });
}
export function notebookDraft(draft) {
  const next = structuredClone(draft);
  if (next.referenceMode !== 'asset-aliases') {
    const entities = next.referenceRoles?.length ? next.referenceRoles : next.entitySnapshots || [];
    const plainNames = text => entities.reduce((text, e) => replaceAlias(text, e.referenceId, e.name || e.referenceId).replaceAll('@' + (e.name || e.referenceId), e.name || e.referenceId), text);
    next.sections = [...entities.map(e => ({ id: crypto.randomUUID(), title: e.name || e.referenceId, text: plainNames(e.snippet) })), ...(next.prompt ? [{ id: crypto.randomUUID(), title: '', text: plainNames(next.prompt) }] : []), ...(next.sections || []).map(s => ({ ...s, text: plainNames(s.text) }))];
    next.assetAliases = (next.references || []).map((assetId, i) => ({ id: 'image' + (i + 1), assetId }));
  }
  next.referenceMode = 'asset-aliases'; next.prompt = ''; next.sections ||= []; next.assetAliases ||= [];
  next.entityRefs = []; next.entitySnapshots = []; next.referenceRoles = [];
  return next;
}

export function elementIdFromFilename(filename, aliases) {
  const stem = filename.replace(/\.[^.]+$/, '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  const base = (/^[a-z]/.test(stem) ? stem : 'element-' + stem).slice(0, 48) || 'element';
  let id = base, n = 2;
  while (aliases.some(a => a.id === id)) { const suffix = '-' + n++; id = base.slice(0, 48 - suffix.length) + suffix; }
  return id;
}
export function removePromptElement(draft, id) {
  const texts = [draft.prompt || '', ...(draft.sections || []).flatMap(s => [s.title, s.text])];
  const mention = new RegExp(`(^|[^a-z0-9_@])@${id}(?![a-z0-9_-])`);
  if (texts.some(text => mention.test(text))) throw new Error(`@${id} is used in this prompt. Remove its mentions before deleting the element.`);
  const next = structuredClone(draft); next.assetAliases = next.assetAliases.filter(a => a.id !== id); return next;
}

export function addMissingPasteElements(draft, text) {
  const next = structuredClone(draft), added = [], skipped = [], mapped = new Map();
  const normalized = text.replace(/(^|[^\p{L}\p{N}_@])@([\p{L}\p{N}_-]+)/gu, (match, prefix, raw) => {
    let full = raw.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'element';
    if (!/^[a-z]/.test(full)) full = 'element-' + full;
    if (mapped.has(full)) return prefix + '@' + mapped.get(full);
    let id = full.slice(0, 48);
    // Distinct long names must not collapse onto the same truncated ID.
    if (full.length > 48) {
      const existing = next.assetAliases.find(a => a.normalizedFrom === full);
      if (existing) id = existing.id;
      else { let n = 2; const base = id; while (next.assetAliases.some(a => a.id === id) || [...mapped.values()].includes(id)) { const suffix = '-' + n++; id = base.slice(0, 48 - suffix.length) + suffix; } }
    }
    mapped.set(full, id);
    if (!next.assetAliases.some(a => a.id === id)) {
      if (next.assetAliases.length >= 50) skipped.push(id);
      else { next.assetAliases.push({ id, assetId: '', source: 'local', ...(full.length > 48 ? { normalizedFrom: full } : {}) }); added.push(id); }
    }
    return prefix + '@' + id;
  });
  return { draft: next, text: normalized, added, skipped };
}

// Prompt aliases belong to the prompt; persistent UUIDs identify reusable elements.
export function attachLibraryElement(draft, element, targetId, { updatePrompts = true } = {}) {
  if (draft.assetAliases.some(a => a.elementId === element.id && a.id !== targetId)) throw new Error('This element is already attached to the prompt.');
  let next = structuredClone(draft);
  let alias = targetId ? next.assetAliases.find(a => a.id === targetId) : null;
  if (targetId && !alias) throw new Error('Prompt element no longer exists.');
  if (!alias) {
    if (next.assetAliases.length >= 50) throw new Error('Use up to 50 prompt elements.');
    alias = { id: elementIdFromFilename(element.referenceId, next.assetAliases), bindingId: crypto.randomUUID() };
    next.assetAliases.push(alias);
  }
  alias.bindingId ||= crypto.randomUUID();
  if (updatePrompts) {
    const textFor = text => replaceAlias(text, element.referenceId, alias.id);
    const renderedSnippet = textFor(element.snippet).trim();
    const snippet = renderedSnippet ? renderedSnippet.startsWith('@' + alias.id) ? renderedSnippet : `@${alias.id}: ${renderedSnippet}` : '';
    // Remove only the previously injected text, leaving other reference notes intact.
    if (alias.injectedSnippet) {
      const section = next.sections.find(s => s.id === alias.referenceSectionId);
      if (section) section.text = section.text.replace(alias.injectedSnippet, '').trim();
    }
    next.sections = next.sections.filter(s => s.elementBindingId !== alias.bindingId);
    if (snippet) {
      const roles = { id: crypto.randomUUID(), title: 'REFERENCE ROLES', text: snippet, elementBindingId: alias.bindingId, elementSectionKind: 'reference' };
      next.sections.unshift(roles);
      alias.referenceSectionId = roles.id;
    }
    next.sections.push(...element.sections.map(s => ({ id: crypto.randomUUID(), title: textFor(s.title), text: textFor(s.text), elementBindingId: alias.bindingId, elementSectionId: s.id })));
    if (next.sections.length > 20) throw new Error('This element would exceed the 20-section prompt limit. Remove sections first.');
    alias.injectedSnippet = snippet;
    alias.elementLinked = true; delete alias.detachedReference; delete alias.detachedSectionIds;
  }
  if (!updatePrompts) alias.elementLinked = false;
  Object.assign(alias, { elementConfigId: element.configId, elementReferenceId: element.referenceId, source: 'element', elementId: element.id, elementVersionId: element.versionId, elementVersion: element.version, elementTitle: element.name, elementAssetSource: element.asset?.source?.type || null, assetId: element.asset?.id || '', name: element.asset?.name || element.name, mediaType: element.asset?.mime.startsWith('video/') ? 'Video' : element.asset?.mime.startsWith('audio/') ? 'Audio' : 'Image' });
  delete alias.sourceProjectId;
  next.references = [...new Set(next.assetAliases.filter(a => a.assetId).map(a => a.assetId))];
  return next;
}

export function referenceIdAt(text, position) {
  for (const match of text.matchAll(/(^|[^a-zA-Z0-9_@])@([a-zA-Z0-9_][a-zA-Z0-9_-]*)/g)) {
    const start = match.index + match[1].length, end = start + match[2].length + 1;
    if (position >= start && position <= end) return match[2];
  }
  return null;
}

// Split legacy shared snippets only when their original text is still present.
export function migrateOwnedSections(draft) {
  const next = structuredClone(draft), emptied = new Set();
  for (const alias of next.assetAliases || []) {
    if (alias.source !== 'element' || alias.elementLinked === false) continue;
    alias.elementLinked = true;
    const reference = next.sections.find(s => s.id === alias.referenceSectionId);
    if (reference && !reference.elementBindingId && alias.injectedSnippet && reference.text.includes(alias.injectedSnippet)) {
      if (next.sections.length >= 20 && reference.text.trim() !== alias.injectedSnippet.trim()) continue;
      const owned = { id: crypto.randomUUID(), title: 'REFERENCE ROLES', text: alias.injectedSnippet, elementBindingId: alias.bindingId, elementSectionKind: 'reference' };
      reference.text = reference.text.replace(alias.injectedSnippet, '').trim();
      if (!reference.text) emptied.add(reference.id);
      next.sections.splice(next.sections.indexOf(reference), 0, owned);
      alias.referenceSectionId = owned.id;
    }
  }
  next.sections = next.sections.filter(s => !emptied.has(s.id) || s.text.trim());
  return next;
}
export function ownedElementPatch(draft, alias, element) {
  const sections = draft.sections.filter(s => s.elementBindingId === alias.bindingId);
  const canonical = text => replaceAlias(text, alias.id, element.referenceId);
  const reference = sections.find(s => s.elementSectionKind === 'reference');
  return {
    baseVersionId: element.versionId, baseConfigId: element.configId,
    ...(reference && reference.elementLinked !== false ? { snippet: canonical(reference.text) } : !alias.detachedReference && alias.referenceSectionId && !draft.sections.some(s => s.id === alias.referenceSectionId) ? { snippet: '' } : {}),
    sections: [...sections.filter(s => s.elementSectionKind !== 'reference' && s.elementLinked !== false).map(s => ({ id: s.elementSectionId || s.id, title: canonical(s.title), text: canonical(s.text) })), ...element.sections.filter(s => (alias.detachedSectionIds || []).includes(s.id))]
  };
}
export function syncOwnedElement(draft, element, bindingId) {
  const next = structuredClone(draft), alias = next.assetAliases.find(a => a.bindingId === bindingId);
  if (!alias || alias.elementLinked === false) return next;
  const local = text => replaceAlias(text, element.referenceId, alias.id);
  const owned = next.sections.filter(s => s.elementBindingId === bindingId);
  const reference = owned.find(s => s.elementSectionKind === 'reference');
  const templates = new Map(element.sections.map(s => [s.id, s]));
  next.sections = next.sections.flatMap(s => {
    if (s.elementBindingId !== bindingId || s.elementLinked === false) return [s];
    if (s.elementSectionKind === 'reference') return [{ ...s, text: local(element.snippet) }];
    const template = templates.get(s.elementSectionId || s.id);
    return template ? [{ ...s, title: local(template.title), text: local(template.text) }] : [];
  });
  if (!reference && !alias.detachedReference && element.snippet && !next.sections.some(s => s.id === alias.referenceSectionId)) {
    const s = { id: crypto.randomUUID(), title: 'REFERENCE ROLES', text: local(element.snippet), elementBindingId: bindingId, elementSectionKind: 'reference' };
    next.sections.unshift(s); alias.referenceSectionId = s.id;
  }
  const existing = new Set(owned.map(s => s.elementSectionId || s.id));
  for (const s of element.sections) if (!existing.has(s.id) && !(alias.detachedSectionIds || []).includes(s.id)) next.sections.push({ id: crypto.randomUUID(), title: local(s.title), text: local(s.text), elementBindingId: bindingId, elementSectionId: s.id });
  if (next.sections.length > 20) throw new Error('Linked element updates would exceed the 20-section limit. Unlink or remove sections first.');
  Object.assign(alias, { elementConfigId: element.configId, elementReferenceId: element.referenceId, elementVersionId: element.versionId, elementVersion: element.version, elementTitle: element.name, elementAssetSource: element.asset?.source?.type || null, assetId: element.asset?.id || '', name: element.asset?.name || element.name, mediaType: element.asset?.mime.startsWith('video/') ? 'Video' : element.asset?.mime.startsWith('audio/') ? 'Audio' : 'Image' });
  alias.injectedSnippet = local(element.snippet); delete alias.elementSyncPending;
  next.references = [...new Set(next.assetAliases.filter(a => a.assetId).map(a => a.assetId))];
  return next;
}
export function unlinkOwnedElement(draft, bindingId) {
  const next = structuredClone(draft), alias = next.assetAliases.find(a => a.bindingId === bindingId);
  if (alias) { alias.elementLinked = false; delete alias.elementSyncPending; }
  for (const s of next.sections) if (s.elementBindingId === bindingId) { s.elementLinked = false; if (s.elementSectionKind === 'reference') alias.detachedReference = true; else alias.detachedSectionIds = [...new Set([...(alias.detachedSectionIds || []), s.elementSectionId || s.id])]; }
  return next;
}
export function reorderPromptSection(sections, fromId, targetId, after = false) {
  const next = [...sections], from = next.findIndex(s => s.id === fromId);
  if (from < 0 || fromId === targetId || !next.some(s => s.id === targetId)) return next;
  const [section] = next.splice(from, 1);
  next.splice(next.findIndex(s => s.id === targetId) + Number(after), 0, section);
  return next;
}

export function isReferenceRoleSection(section) { return section.elementSectionKind === 'reference' || section.title.trim().toUpperCase() === 'REFERENCE ROLES'; }
export function composeNotebookSections(sections) {
  const refs = sections.filter(isReferenceRoleSection).filter(s => s.text.trim());
  let grouped = false;
  return sections.flatMap(s => {
    if (isReferenceRoleSection(s)) {
      if (grouped) return []; grouped = true;
      return refs.length ? ['REFERENCE ROLES\n' + refs.map(s => s.text).join('\n')] : [];
    }
    return s.text.trim() ? [s.title.trim() ? `${s.title}\n${s.text}` : s.text] : [];
  });
}
export function toggleOwnedSection(draft, sectionId, linked) {
  const next = structuredClone(draft), section = next.sections.find(s => s.id === sectionId);
  const alias = section && next.assetAliases.find(a => a.bindingId === section.elementBindingId);
  if (!alias) return next;
  section.elementLinked = linked;
  if (section.elementSectionKind === 'reference') alias.detachedReference = !linked;
  else {
    const ids = new Set(alias.detachedSectionIds || []), id = section.elementSectionId || section.id;
    linked ? ids.delete(id) : ids.add(id); alias.detachedSectionIds = [...ids];
  }
  alias.elementLinked = next.sections.some(s => s.elementBindingId === alias.bindingId && s.elementLinked !== false);
  if (!alias.elementLinked) delete alias.elementSyncPending;
  return next;
}

export function hasPromptContent(draft) {
  return Boolean(draft?.prompt?.trim() || draft?.sections?.some(s => s.text?.trim()) || draft?.assetAliases?.some(a => a.assetId || a.elementId));
}

export function recoverWindowDraft(entries, projectId, promptId, currentKey) {
  const candidates = [];
  for (const [key, value] of entries) {
    if (key === currentKey || !key.startsWith('damage-drafts:') || !key.endsWith(':' + projectId)) continue;
    try {
      const records = JSON.parse(value);
      if (!Array.isArray(records)) continue;
      for (const record of records) if (record.promptId === promptId && hasPromptContent(record.draft)) candidates.push({ ...record, sourceKey: key });
    } catch { /* A damaged window record must not prevent other drafts from recovering. */ }
  }
  candidates.sort((a, b) => Number(Boolean(b.dirty)) - Number(Boolean(a.dirty)) || (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || ''));
  return candidates.length ? structuredClone(candidates[0]) : null;
}

export function promptReferenceStatus(draft, alias) {
  const owned = alias.bindingId ? draft.sections.filter(s => s.elementBindingId === alias.bindingId) : [];
  return {
    media: alias.assetId ? alias.mediaType || 'Image' : null,
    element: Boolean(alias.elementId),
    role: owned.some(s => isReferenceRoleSection(s) && s.text.trim()),
    sections: owned.filter(s => !isReferenceRoleSection(s)).length
  };
}

export function removeNotebookSection(draft, sectionId, removeFromElement = false) {
  const next = removeFromElement ? structuredClone(draft) : toggleOwnedSection(draft, sectionId, false);
  next.sections = next.sections.filter(s => s.id !== sectionId);
  return next;
}

export function toggleReferenceRoleLinks(draft, linked) {
  let next = structuredClone(draft);
  for (const section of draft.sections.filter(isReferenceRoleSection)) {
    if (section.elementBindingId) next = toggleOwnedSection(next, section.id, linked);
  }
  return next;
}

export function reorderPromptSections(sections, fromIds, targetId, after = false) {
  const ids = new Set(fromIds), moving = sections.filter(s => ids.has(s.id));
  if (!moving.length || ids.has(targetId) || !sections.some(s => s.id === targetId)) return [...sections];
  const next = sections.filter(s => !ids.has(s.id));
  next.splice(next.findIndex(s => s.id === targetId) + Number(after), 0, ...moving);
  return next;
}
