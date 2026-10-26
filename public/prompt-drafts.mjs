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
  const draft = structuredClone(savedWins ? saved : latest?.draft || saved);
  if (draft && prompt.name) draft.title = prompt.name;
  return { draft, history: Boolean(latest && !savedWins) };
}
export function openSavedPromptRecord(record, prompt) {
  const next = structuredClone(record);
  next.savedDraftBackups ||= [];
  next.savedDraftBackups.push({ draft: structuredClone(record.draft), baseline: record.baseline, dirty: record.dirty, history: record.history, updatedAt: record.updatedAt });
  next.draft = structuredClone(prompt.draft); next.draft.promptId = prompt.id;
  if (prompt.name) next.draft.title = prompt.name;
  next.baseline = fingerprint(next.draft); next.dirty = false; next.history = false; next.explicitHistory = false;
  next.updatedAt = prompt.updatedAt || new Date().toISOString();
  return next;
}
export function savedInputsDiffer(prompt, draft, baseline) {
  // Compare the saved baseline in notices so typing local edits does not look
  // like a new external update. Reconciliation compares clean drafts directly.
  const previous = baseline ? JSON.parse(baseline) : draft;
  return Boolean(prompt?.draftUpdatedAt && prompt.draft && fingerprint({ ...prompt.draft, title: '' }) !== fingerprint({ ...previous, title: '' }));
}
export function reconcilePromptRecord(record, prompt) {
  // Edited and explicitly opened history drafts stay intact, with an explicit
  // latest-saved action in the composer. Clean cached drafts can advance safely.
  let next = (savedTemplateDiffers(prompt, record.draft) || (savedInputsDiffer(prompt,record.draft) && prompt.draftUpdatedAt > (record.updatedAt || ''))) && !record.dirty && !record.explicitHistory ? openSavedPromptRecord(record, prompt) : record;
  if (prompt?.name && !next.explicitHistory && next.draft.title !== prompt.name) {
    next = structuredClone(next); next.draft.title = prompt.name;
    if (!next.dirty) next.baseline = fingerprint(next.draft);
  }
  return next;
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

// Word-level comparison preserves whitespace and punctuation exactly. Bound the
// matrix for very long sections, where a common-prefix/suffix diff stays cheap.
export function highlightTextDiff(before, after) {
  const tokenize = text => text.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) || [];
  const a = tokenize(before), b = tokenize(after), left = [], right = [];
  const append = (list, text, changed) => {
    if (!text) return;
    if (list.at(-1)?.changed === changed) list.at(-1).text += text;
    else list.push({ text, changed });
  };
  if (a.length * b.length > 1000000) {
    let start = 0, end = 0;
    while (start < Math.min(a.length, b.length) && a[start] === b[start]) start++;
    while (end < Math.min(a.length, b.length) - start && a[a.length - end - 1] === b[b.length - end - 1]) end++;
    for (const [tokens, output] of [[a, left], [b, right]]) {
      append(output, tokens.slice(0, start).join(''), false);
      append(output, tokens.slice(start, tokens.length - end).join(''), true);
      append(output, end ? tokens.slice(-end).join('') : '', false);
    }
  } else {
    const rows = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
    for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--)
      rows[i][j] = a[i] === b[j] ? rows[i + 1][j + 1] + 1 : Math.max(rows[i + 1][j], rows[i][j + 1]);
    let i = 0, j = 0;
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i] === b[j]) { append(left, a[i++], false); append(right, b[j++], false); }
      else if (i < a.length && (j === b.length || rows[i + 1][j] >= rows[i][j + 1])) append(left, a[i++], true);
      else append(right, b[j++], true);
    }
  }
  return { before: left, after: right };
}
