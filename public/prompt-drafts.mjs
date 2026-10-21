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
