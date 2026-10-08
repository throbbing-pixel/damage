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
  next.prompt = replaceAlias(next.prompt || '', from, to);
  next.sections = next.sections.map(s => ({ ...s, title: replaceAlias(s.title, from, to), text: replaceAlias(s.text, from, to) }));
  return next;
}
export function fingerprint(draft) {
  const { title, prompt, sections, assetAliases, tags, provider, model, duration, ratio, resolution, audio, seed, draftMode } = draft;
  return JSON.stringify({ title, prompt, sections, assetAliases, tags, provider, model, duration, ratio, resolution, audio, seed, draftMode: Boolean(draftMode) });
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
