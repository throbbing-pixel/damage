import { isActivePrompt } from './project-prompts.mjs';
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
  if (!prompt?.draftUpdatedAt || !prompt.draft) return false;
  const normalize = value => Array.isArray(value) ? value.map(normalize) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, normalize(value[key])])) : value;
  const inputs = value => JSON.stringify(normalize(JSON.parse(fingerprint({ ...value, title: '', seedMode: value.seedMode || (value.seed >= 0 ? 'fixed' : 'random') }))));
  const saved = inputs(prompt.draft);
  // An applied update may still have the original baseline. Nothing is missing
  // when the current composer already contains exactly the saved inputs.
  if (saved === inputs(draft)) return false;
  const previous = baseline ? JSON.parse(baseline) : draft;
  return saved !== inputs(previous);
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

// Large window draft books belong in IndexedDB, not the 5 MB localStorage pool.
export function indexedDraftBackend(indexedDB) {
  let opening;
  const open = () => opening ||= new Promise((resolve, reject) => {
    const request = indexedDB.open('damage-drafts', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('books');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return {
    async entries() {
      const db = await open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction('books', 'readonly'), entries = [];
        const request = tx.objectStore('books').openCursor();
        request.onsuccess = () => { const cursor = request.result; if (cursor) { entries.push([cursor.key, cursor.value]); cursor.continue(); } };
        tx.oncomplete = () => resolve(entries);
        tx.onabort = tx.onerror = () => reject(tx.error || new Error('Could not read local drafts.'));
      });
    },
    async put(key, value) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction('books', 'readwrite');
        tx.objectStore('books').put(value, key);
        tx.oncomplete = () => resolve();
        tx.onabort = tx.onerror = () => reject(tx.error || new Error('Could not save local drafts.'));
      });
    }
  };
}
export function createDraftStorage(legacy, backend, onError = () => {}, onSaved = () => {}) {
  const cache = new Map(); let pending = Promise.resolve(), failures = new Map(), saving = 0;
  const isDraft = key => key.startsWith('damage-drafts:');
  return {
    async init() {
      for (const entry of await backend.entries()) cache.set(...entry);
      // Copy every legacy window/project and backup. Remove only after commit,
      // and never remove a value another still-open tab has since replaced.
      for (const key of Object.keys(legacy).filter(isDraft)) {
        const value = legacy.getItem(key); if (value === null) continue;
        cache.set(key, value);
        await backend.put(key, value);
        if (legacy.getItem(key) === value) legacy.removeItem(key);
      }
    },
    getItem(key) { return legacy.getItem(key) ?? cache.get(key) ?? null; },
    entries() { return [...new Map([...cache, ...Object.entries(legacy).filter(([key]) => isDraft(key))])]; },
    setItem(key, value) {
      cache.set(key, value); saving++;
      const previous = legacy.getItem(key);
      pending = pending.catch(() => {}).then(() => backend.put(key, value)).then(() => {
        failures.delete(key);
        if (previous !== null && legacy.getItem(key) === previous) legacy.removeItem(key);
        if (--saving === 0 && !failures.size) onSaved();
      }, error => { saving--; failures.set(key, error); onError(error); });
      return pending;
    },
    async flush() { await pending; if (failures.size) throw failures.values().next().value; },
    get pending() { return saving > 0; }
  };
}

// Template editing copies have no prompt ID, but must survive navigation and reload.
export function restorableDraftRecords(records, prompts) {
  // Recover template copies made before the explicit editing marker existed.
  for (const record of records) if (!record.promptId && !record.history && record.draft?.templateSource && record.draft.title === record.draft.templateSource.name) record.templateEdit ||= structuredClone(record.draft.templateSource);
  return records.filter(record => record.templateEdit || prompts.some(prompt => prompt.id === record.promptId && isActivePrompt(prompt)));
}
