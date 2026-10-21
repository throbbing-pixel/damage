import { fingerprint, hasPromptContent } from './prompt-state.mjs';

export function newerSavedPrompt(prompt, draft) {
  const saved = prompt?.draft?.templateSource, local = draft?.templateSource;
  return Boolean(saved && local && saved.templateId === local.templateId && saved.version > local.version);
}
export function savedTemplateDiffers(prompt, draft) {
  const saved = prompt?.draft?.templateSource, local = draft?.templateSource;
  return Boolean(saved && local && saved.templateId === local.templateId && saved.versionId !== local.versionId);
}
export function preferredPromptSnapshot(prompt, jobs = []) {
  const latest = jobs.filter(j => j.draft?.promptId === prompt.id).sort((a,b) => (b.createdAt || '').localeCompare(a.createdAt || ''))[0];
  const saved = hasPromptContent(prompt.draft) ? prompt.draft : null;
  const savedWins = saved && (!latest || newerSavedPrompt(prompt, latest.draft) || (prompt.updatedAt && savedTemplateDiffers(prompt, latest.draft)) || (prompt.updatedAt && prompt.updatedAt >= latest.createdAt));
  return { draft: structuredClone(savedWins ? saved : latest?.draft || saved), history: Boolean(latest && !savedWins) };
}
export function openSavedPromptRecord(record, prompt) {
  const next = structuredClone(record);
  next.savedDraftBackups ||= [];
  next.savedDraftBackups.push({ draft: structuredClone(record.draft), baseline: record.baseline, dirty: record.dirty, history: record.history, updatedAt: record.updatedAt });
  next.draft = structuredClone(prompt.draft); next.draft.promptId = prompt.id;
  next.baseline = fingerprint(next.draft); next.dirty = false; next.history = false; next.explicitHistory = false;
  next.updatedAt = prompt.updatedAt || new Date().toISOString();
  return next;
}
export function reconcilePromptRecord(record, prompt) {
  // Edited and explicitly opened history drafts stay intact, with an explicit
  // latest-saved action in the composer. Clean cached drafts can advance safely.
  return savedTemplateDiffers(prompt, record.draft) && !record.dirty && !record.explicitHistory ? openSavedPromptRecord(record, prompt) : record;
}

export function captureTemplateSource(project, record) {
  if (!project?.draft || !record || (project.draft.promptId || null) !== (record.promptId || null)) throw new Error('The selected prompt changed. Reopen Save as template for the prompt you want.');
  return { projectId: project.id, recordId: record.id, promptId: record.promptId || null, draft: structuredClone(project.draft) };
}

// Summarize authored text, not per-prompt values or reference media.
export function templateContentChanges(draft, version) {
  const base = version.draft, changes = [];
  if ((draft.prompt || '') !== (base.prompt || '')) changes.push('Introductory prompt text');
  const key = s => s.templateSectionId || s.id, used = new Set(), order = [];
  for (const section of draft.sections || []) {
    const original = (base.sections || []).find(s => key(s) === key(section)) || (base.sections || []).find(s => !used.has(s) && s.title === section.title);
    if (original) { used.add(original); order.push(key(original)); }
    if (!original || original.title !== section.title || original.text !== section.text) changes.push(section.title || 'Untitled section');
  }
  for (const section of base.sections || []) if (!used.has(section)) changes.push((section.title || 'Untitled section') + ' (removed)');
  if (!changes.length && order.some((k, i) => k !== key(base.sections[i]))) changes.push('Section order');
  return [...new Set(changes)];
}

// Retain both sides verbatim so template saves can be reviewed without expanding variables.
export function templateTextDiff(draft, version) {
  const base = version?.draft || {}, result = [], used = new Set();
  if ((base.prompt || '') !== (draft.prompt || '')) result.push({ title: 'Introductory prompt', before: base.prompt || '', after: draft.prompt || '' });
  const originals = base.sections || [], order = [];
  for (const section of draft.sections || []) {
    const id = section.templateSectionId || section.id;
    const original = originals.find(s => !used.has(s) && id && (s.templateSectionId || s.id) === id)
      || originals.find(s => !used.has(s) && s.title === section.title);
    if (original) { used.add(original); order.push(originals.indexOf(original)); }
    if (!original || original.title !== section.title || original.text !== section.text) result.push({
      title: section.title || 'Untitled section', beforeTitle: original?.title || '',
      before: original?.text || '', after: section.text || '', status: !original ? 'Added' : 'Changed'
    });
  }
  for (const section of originals) if (!used.has(section)) result.push({ title: section.title || 'Untitled section', before: section.text || '', after: '', status: 'Removed' });
  if (order.some((n, i) => i > 0 && n < order[i - 1])) result.push({ title: 'Section order', before: originals.map(s => s.title || 'Untitled section').join(' → '), after: (draft.sections || []).map(s => s.title || 'Untitled section').join(' → ') });
  return result;
}
