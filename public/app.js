import { setupStorage } from '/storage-ui.mjs';
import { costBadge, setupCosts, showQuote } from '/cost-ui.mjs';
import { attemptCost, quote, usd } from '/costs.mjs';
import { setupStops } from '/recording-stops.mjs';
import { variableTooltip } from '/variables.mjs';
import { seedInput, seedSequence, recordedSeed } from '/generation-seed.mjs';
import { selectionActions, setupSelectionUI } from '/selection-ui.mjs';
import { setupPitchLeaderboard } from '/pitch-leaderboard-ui.mjs';
import { importedAssets, libraryPage } from '/library-assets.mjs';
import { isActivePrompt } from '/project-prompts.mjs';
import { createProjectPromptUI } from '/project-prompt-ui.mjs';
import { renderToolCatalog } from '/tools-ui.mjs';
import { createReviewUI } from '/review-ui.mjs';
import { setupAssetContextMenu } from '/asset-context-menu.mjs';
import { restorableDraftRecords, preferredPromptSnapshot, reconcilePromptRecord, openSavedPromptRecord, createDraftStorage, indexedDraftBackend } from '/prompt-drafts.mjs';
import { createGenerationSounds } from '/generation-sounds.mjs';
import { createVariableUI } from '/variable-ui.mjs';
import { promptNeedsInspection, jobsForActivePrompts, jobsForPrompt, promptSidebarStatus, pitchCheckPending, promptTakeRevisions, takeReviewStatus, statusListHeights, upscaleState, canRetryTake, latestSubmissionTakeIds, promptsInGeneration, promptTakeSummary, generationErrorMessage, sortPromptGenerationSections, generationPrompt, draftFromTake, selectedTakeId } from '/generations.mjs';
import { aliasPattern, renameAlias, fingerprint, notebookDraft, elementIdFromFilename, removePromptElement, addMissingPasteElements, attachLibraryElement, referenceIdAt, migrateOwnedSections, ownedElementPatch, syncOwnedElement, unlinkOwnedElement, reorderPromptSections, isReferenceRoleSection, toggleOwnedSection, toggleReferenceRoleLinks, removeNotebookSection, promptReferenceStatus, hasPromptContent, recoverWindowDraft } from '/prompt-state.mjs';
const $ = id => document.getElementById(id);
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const humanLibraryUrl = () => '/api/library?projectId=' + encodeURIComponent(project.id);
let libraryAssets = [], humanLoading = false, humanError = '';
let projects = [], project = null, config, folder = 'elements', selected = null, activeTag = '', tab = 'assets';
let workspaceMode = 'composer';
let lastPromptWorkspace = localStorage.getItem('damage-prompt-workspace') === 'generations' ? 'generations' : 'composer';
const watchedThisVisit = new Set(), retryingJobs = new Set();
const generationSounds = createGenerationSounds();
let liveUpdatesPaused = localStorage.getItem('damage-pause-live-updates') === 'true';
let selectedJob = null, generationViewerKey = '';
let selectedElement = null, selectedHumanAsset = null;
let referenceResizeObserver;
const mediaDimensions = new Map();
let draftBook = [], activeDraft = null, pendingHistory = null;
const windowId = sessionStorage.getItem('damage-window-id') || crypto.randomUUID();
sessionStorage.setItem('damage-window-id', windowId);
const bookKey = id => 'damage-drafts:' + windowId + ':' + id;
const draftBackend=indexedDraftBackend(indexedDB);
const draftStorage = createDraftStorage(localStorage, draftBackend, () => { $('save-state').textContent = 'NOT SAVED'; toast('Could not save this draft. Keep this window open and try again.', true); }, () => { $('save-state').textContent = activeDraft?.dirty ? 'DRAFT · KEPT LOCALLY' : 'LOCAL DRAFT'; });
let saveTimer, draftRevision = 0, toastTimer, polling = false, generating = false;
const folderNames = { all: 'Project assets', human: 'Real Human' };
const projectPromptUI = createProjectPromptUI({ context: () => ({ project, promptId: activeDraft?.promptId }), persist: persistDraft, api, toast,
  updated: async (prompts, name, groups) => {
    await persistDraft();
    for (const prompt of prompts) Object.assign(project.prompts.find(p => p.id === prompt.id), prompt, { archivedAt: prompt.archivedAt || null });
    if (groups) project.promptGroups = groups;
    const summary = projects.find(p => p.id === project.id);
    if (name) { project.name = name; if (summary) summary.name = name; }
    if (summary) summary.prompts = project.prompts;
    if (project.prompts.some(p => p.id === activeDraft?.promptId && !isActivePrompt(p))) {
      const next = project.prompts.find(isActivePrompt);
      if (next) await selectPrompt(next.id); else activateDraft(newDraftRecord(blankDraft('Untitled prompt', null), null));
    }
    storeWindowDraft(); renderSidebar(); renderJobs();
  }, applyTemplate: version => variableUI.applyActiveTemplate(version)
});
const reviewUI = createReviewUI({ context: () => ({ project, jobId: selectedJob }), api, refresh: id => refreshProject(id), backgroundRefresh: id => refreshProject(id, { background: true }), updatesPaused: () => liveUpdatesPaused, toast, changed: () => { generationSounds.observe(project.id,project.jobs,project); renderSidebar(); renderJobs(); } });
const variableUI = createVariableUI({ context: () => ({ project, record: activeDraft, elements: reusableElements, humans: libraryAssets, drafts: draftBook }), changed: () => updateDraft(), persist: () => persistDraft(), api, createPrompt: prompt => { project.prompts.push(prompt); activateDraft(newDraftRecord(prompt.draft, prompt.id)); }, editTemplate: version => {
  let d = structuredClone(version.draft); d.promptId = null; d.title = version.name;
  for (const section of d.sections || []) if (section.elementBindingId) d = toggleOwnedSection(d, section.id, false);
  for (const alias of d.assetAliases || []) { alias.elementLinked = false; delete alias.elementSyncPending; }
  d.templateSource = { templateId: version.templateId, versionId: version.id, version: version.version, name: version.name };
  const record = draftBook.find(r => r.templateEdit?.versionId === version.id) || newDraftRecord(d, null);
  record.templateEdit ||= structuredClone(d.templateSource);
  activateDraft(record);
}, templateSaved: version => {
  if (!activeDraft?.templateEdit) return;
  const source = { templateId: version.templateId, versionId: version.id, version: version.version, name: version.name };
  activeDraft.templateEdit = source; project.draft.templateSource = structuredClone(source);
  activeDraft.baseline = fingerprint(project.draft); storeWindowDraft(); variableUI.render(); renderDraftList();
}, restoreDraft: revision => {
  const record = newDraftRecord(revision.draft, revision.promptId); record.dirty = true;
  activateDraft(record); toast('Previous draft opened. Your other drafts are preserved.');
}, updatedPrompts: prompts => {
  for (const prompt of prompts) {
    const index = project.prompts.findIndex(p => p.id === prompt.id); project.prompts[index] = prompt;
    const record = draftBook.find(d => d.id === activeDraft?.id && d.promptId === prompt.id) || [...draftBook].reverse().find(d => d.promptId === prompt.id && d.dirty) || [...draftBook].reverse().find(d => d.promptId === prompt.id);
    if (record) {
      record.templateUpdateHistory ||= []; record.templateUpdateHistory.push(structuredClone(record.draft));
      record.draft = structuredClone(prompt.draft); record.updatedAt = prompt.updatedAt; record.baseline = fingerprint(record.draft); record.dirty = false; record.history = false; record.explicitHistory = false;
      if (record === activeDraft) loadDraft(record.draft);
    }
  }
  storeWindowDraft(); draftStorage.setItem(bookKey(project.id), JSON.stringify(draftBook)); renderSidebar();
}, openLatestSaved: async () => {
  await persistDraft();
  const prompt = project.prompts.find(p => p.id === activeDraft?.promptId);
  if (!prompt?.draft) return;
  Object.assign(activeDraft, openSavedPromptRecord(activeDraft, prompt));
  activateDraft(activeDraft); toast('Latest saved prompt opened. Your previous local draft is preserved.');
}, openPreviousLocal: async () => {
  await persistDraft();
  const backup = activeDraft?.savedDraftBackups?.at(-1);
  if (!backup) return;
  const record = newDraftRecord(backup.draft, activeDraft.promptId, backup.history);
  record.baseline = backup.baseline || fingerprint(record.draft); record.dirty = backup.dirty; record.explicitHistory = true;
  activateDraft(record); toast('Previous local draft opened. The latest saved prompt is unchanged.');
}, toast });
async function api(url, method = 'GET', data) {
  const response = await fetch(url, { method, ...(data !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) } : {}) });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error || 'Request failed.'), { status: response.status });
  return result;
}
const projectUrl = (suffix = '', id = project?.id) => `/api/projects/${id}${suffix}`;
const assetUrl = a => projectUrl(`/assets/${a.id}/file`);
function toast(message, error = false) { clearTimeout(toastTimer); $('toast').textContent = message; $('toast').classList.toggle('error', error); $('toast').hidden = false; toastTimer = setTimeout(() => $('toast').hidden = true, error ? 8000 : 4000); }
function safe(fn) { return async event => { try { await fn(event); } catch (error) { toast(error.message, true); } }; }
function tagsFrom(input) { return [...new Set(input.split(',').map(t => t.trim().replace(/^#/, '').toLowerCase()).filter(Boolean))]; }
function chosenProvider() { return config.providers.find(provider => provider.id === $('provider').value); }
function chosenModel() { return chosenProvider()?.models.find(model => model.id === $('model').value); }
function readDraft() {
  const aliases = structuredClone(project?.draft.assetAliases || []);
  const seedMode = chosenProvider()?.id === 'higgsfield' || chosenModel()?.supportsSeed === false ? 'random' : $('seed-mode').value;
  return { title: $('shot-title').value, reviewCriteria: structuredClone(project?.draft.reviewCriteria || []), variables: structuredClone(project?.draft.variables || []), ...(project?.draft.templateSource ? { templateSource: structuredClone(project.draft.templateSource) } : {}), prompt: '', referenceMode: 'asset-aliases', promptId: activeDraft?.promptId || null, tags: tagsFrom($('shot-tags').value), references: [...new Set(aliases.filter(a => a.assetId).map(a => a.assetId))], assetAliases: aliases, sections: structuredClone(project?.draft.sections || []), entityRefs: [], referenceRoles: [], provider: $('provider').value, model: $('model').value, duration: Number($('duration').value), ratio: $('ratio').value, resolution: $('resolution').value, audio: $('audio').checked, draftMode: $('draft-mode').checked, seedMode, seed: ['random','provider-random'].includes(seedMode) ? -1 : seedInput($('seed').value, project?.draft.seed ?? 0).value };
}
function storeWindowDraft() {
  if (!project || !activeDraft) return;
  activeDraft.draft = structuredClone(project.draft);
  activeDraft.updatedAt = new Date().toISOString();
  activeDraft.dirty = fingerprint(activeDraft.draft) !== activeDraft.baseline;
  draftStorage.setItem(bookKey(project.id), JSON.stringify(draftBook));
  draftStorage.setItem(bookKey(project.id) + ':active', activeDraft.id);
  $('save-state').textContent = activeDraft.dirty ? 'DRAFT · KEPT LOCALLY' : activeDraft.history ? 'GENERATION SNAPSHOT' : 'LOCAL DRAFT';
}
function updateDraft() {
  if (!project) return;
  project.draft = readDraft(); draftRevision++;
  try { storeWindowDraft(); } catch (e) { $('save-state').textContent = 'NOT SAVED'; toast('Could not keep this draft locally. Export it before closing this window.', true); }
  $('char-count').textContent = `${project.draft.sections.reduce((n, s) => n + s.title.length + s.text.length, 0).toLocaleString()} / 10,000`;
  $('preview-format').textContent = `${$('ratio').value} · ${$('resolution').value}`;
  renderGenerate(); renderDraftList(); renderReferenceHighlights(); updateReferenceStatuses(); variableUI.render(); renderReferenceDock();
}
async function persistDraft() { await flushOwnedSections(); await flushElementSave(); await flushOwnedSections(); clearTimeout(saveTimer); storeWindowDraft(); await draftStorage.flush(); }
function blankDraft(title, promptId) {
  return { ...project.draft, variables: [], reviewCriteria: [], templateSource: undefined, resolvedPrompt: undefined, submittedPrompt: undefined, title, promptId, prompt: '', sections: [{ id: crypto.randomUUID(), title: '', text: '' }], referenceMode: 'asset-aliases', assetAliases: [], references: [], tags: [], entityRefs: [], entitySnapshots: [], referenceRoles: [] };
}
function newDraftRecord(draft, promptId, history = false) {
  const value = notebookDraft(draft); value.promptId = promptId;
  const record = { id: crypto.randomUUID(), promptId, draft: value, baseline: fingerprint(value), dirty: false, history, createdAt: new Date().toISOString() };
  draftBook.push(record); return record;
}
function loadDraft(draft) {
  selectedElement = null; selectedHumanAsset = null;
  project.draft = migrateOwnedSections(notebookDraft(draft));
  const skipped = new Set();
  for (let i = 0; i < project.draft.sections.length; i++) {
    for (const field of ['title', 'text']) {
      const result = addMissingPasteElements(project.draft, project.draft.sections[i][field]);
      project.draft = result.draft; project.draft.sections[i][field] = result.text;
      result.skipped.forEach(id => skipped.add(id));
    }
  }
  if (skipped.size) toast('This prompt exceeds the 50-element limit. Remove unused elements before adding more.', true);
  pendingOwnedSections.clear();
  for (const alias of project.draft.assetAliases) if (alias.elementSyncPending && alias.elementLinked !== false) pendingOwnedSections.add(alias.bindingId);
  if (pendingOwnedSections.size) { clearTimeout(ownedSaveTimer); ownedSaveTimer = setTimeout(() => flushOwnedSections().catch(error => toast('Element sync paused: ' + error.message, true)), 600); }
  renderSections();
  $('shot-title').value = project.draft.title || ''; $('shot-tags').value = (project.draft.tags || []).join(', ');
  $('provider').value = project.draft.provider || 'modelark'; renderModels(project.draft.model); renderDurations(project.draft.duration);
  $('ratio').value = project.draft.ratio; $('resolution').value = project.draft.resolution; $('audio').checked = project.draft.audio; $('seed').value = project.draft.seed; $('seed-mode').value = project.draft.seedMode || (project.draft.seed >= 0 ? 'fixed' : 'random'); $('draft-mode').checked = Boolean(project.draft.draftMode);
  $('preview-format').textContent = `${project.draft.ratio} · ${project.draft.resolution}`;
  renderReferences(); renderGenerate(); renderDraftList(); renderJobs(); variableUI.render();
  $('char-count').textContent = `${project.draft.sections.reduce((n, s) => n + s.title.length + s.text.length, 0).toLocaleString()} / 10,000`;
}
function activateDraft(record, view = 'composer') { reviewUI.flush(); Object.assign(record, reconcilePromptRecord(record, project.prompts.find(p => p.id === record.promptId))); activeDraft = record; showWorkspace(view); loadDraft(record.draft); if (!record.dirty) record.baseline = fingerprint(project.draft); storeWindowDraft(); renderSidebar(); }
function renderDraftList() {
  const prompts = (project?.prompts || []).filter(isActivePrompt);
  const rows = [];
  for (const prompt of prompts) {
    const records = draftBook.filter(d => d.promptId === prompt.id);
    const primary = records.find(d => d.id === activeDraft?.id) || [...records].reverse().find(d => d.dirty) || records.at(-1);
    rows.push({ prompt, record: primary });
    for (const record of records) if (record !== primary && record.dirty) rows.push({ prompt, record });
  }
  $('draft-list').innerHTML = rows.map(({ prompt, record }) => {
    const uninspected = promptNeedsInspection(project.jobs || [],{promptId:prompt.id,title:prompt.name});
    const status = promptSidebarStatus(project.jobs || [], {promptId:prompt.id,title:prompt.name});
    const indicator = `<span class="prompt-status-indicator" data-tone="${status.tone}" aria-label="${status.label}">${status.kind === 'spinner' ? '<i class="generation-spinner" aria-hidden="true"></i>' : status.kind === 'light' ? '<i class="prompt-status-light" aria-hidden="true"></i>' : ''}</span>`;
    return `<div class="prompt-list-row"><button aria-current="${record?.id === activeDraft?.id}" class="draft-button studio-selection-arrow ${record?.id === activeDraft?.id ? 'active' : ''} ${record?.dirty ? 'dirty' : ''}" ${record ? `data-draft="${record.id}"` : `data-prompt="${prompt.id}"`} aria-label="${escape(prompt?.name || record?.draft.title || 'Untitled prompt')}${record?.dirty ? ' (edited)' : ''}${uninspected ? ' (new takes to inspect)' : ''}"><span class="prompt-uninspected-dot" ${uninspected ? '' : 'data-empty'} aria-hidden="true"></span><strong>${escape(prompt?.name || record?.draft.title || 'Untitled prompt')}</strong>${indicator}</button></div>`; }).join('') || '<p class="hint">Create a prompt to start composing.</p>';
  $('new-prompt').disabled = !project;
  $('manage-project-prompts').disabled = !project;
  $('delete-prompt').disabled = !project?.prompts.some(p => p.id === activeDraft?.promptId && !p.deletedAt);
}
function recoverOtherWindowDraft(promptId) {
  const recovered = recoverWindowDraft(draftStorage.entries(), project.id, promptId, bookKey(project.id));
  if (!recovered) return null;
  const record = { ...recovered, id: crypto.randomUUID(), recoveredFrom: { key: recovered.sourceKey, id: recovered.id } };
  delete record.sourceKey;
  record.baseline ||= fingerprint(record.draft);
  draftBook.push(record);
  toast('Recovered this prompt from another window. Its original draft is preserved.');
  return record;
}
async function selectPrompt(id) {
  await persistDraft();
  let record = [...draftBook].reverse().find(d => d.promptId === id && d.dirty) || [...draftBook].reverse().find(d => d.promptId === id);
  const prompt = project.prompts.find(p => p.id === id);
  if ((!record && !hasPromptContent(prompt.draft)) || (record && !record.dirty && !hasPromptContent(record.draft) && !hasPromptContent(prompt.draft))) record = recoverOtherWindowDraft(id) || record;
  if (!record) { const snapshot = preferredPromptSnapshot(prompt, project.jobs); record = newDraftRecord(snapshot.draft || blankDraft(prompt.name, id), id, snapshot.history); }
  activateDraft(record, lastPromptWorkspace);
}
async function requestHistory(draft) {
  const ownerId = project.id, snapshot = structuredClone(draft);
  await persistDraft();
  if (project?.id !== ownerId) return;
  pendingHistory = { projectId: ownerId, draft: snapshot };
  if (activeDraft?.dirty || draftBook.some(record => record.promptId === snapshot.promptId)) $('history-dialog').showModal(); else openHistory();
}
function openHistory(discard = false) {
  if (!pendingHistory || project?.id !== pendingHistory.projectId) { pendingHistory = null; $('history-dialog').close(); return; }
  const draft = pendingHistory.draft;
  const promptId = draft.promptId || activeDraft?.promptId || null;
  if (discard && promptId) draftBook = draftBook.filter(record => record.promptId !== promptId);
  const record = newDraftRecord(draft, promptId, true);
  record.explicitHistory = true;
  pendingHistory = null; $('history-dialog').close(); activateDraft(record); toast(discard ? 'Recorded prompt loaded. Its previous drafts in this window were discarded.' : 'Recorded prompt loaded. Your previous draft is preserved.');
}
function renderModels(value) {
  const provider = chosenProvider();
  $('model').innerHTML = (provider?.models || []).map(model => `<option value="${model.id}">${model.name}</option>`).join('');
  if (value && provider?.models.some(model => model.id === value)) $('model').value = value;
}
function renderDurations(value = Number($('duration').value) || 5) {
  const model = chosenModel();
  if (!model) return;
  const durations=model.durations || Array.from({length:model.maxDuration-(model.minDuration||4)+1},(_,i)=>i+(model.minDuration||4));
  $('duration').innerHTML=durations.map(n=>`<option value="${n}">${n} seconds</option>`).join('');
  $('duration').value=durations.includes(value)?value:durations[0];
  const previousResolution = $('resolution').value || '720p';
  $('resolution').innerHTML = (model.resolutions || ['480p', '720p']).map(r => `<option>${r}</option>`).join('');
  $('resolution').value = (model.resolutions || ['480p', '720p']).includes(previousResolution) ? previousResolution : '720p';
  for (const option of $('ratio').options) option.disabled = Boolean(model.ratios && !model.ratios.includes(option.value));
  if (model.ratios && !model.ratios.includes($('ratio').value)) $('ratio').value = model.ratios[0];
  if (model.audioRequired) $('audio').checked = true;
  if (model.supportsSeed === false) $('seed').value = -1;
  $('model-hint').textContent = model.references === 1 ? 'Text to video · One first-frame image' : model.imageReferences ? `Up to ${model.imageReferences} images, ${model.videoReferences} videos and ${model.audioReferences} audio clips · 4–${model.maxDuration}s` : `Text to video · Up to ${model.references} reference assets`;
}
function renderSidebar() {
  costBadge(project);
  $('hidden-projects-toggle').hidden = !projects.some(p => p.hidden);
  const visibleProjects = projects.filter(p => !p.hidden || $('show-hidden-projects').checked);
  $('projects').innerHTML = visibleProjects.length ? visibleProjects.map(p => `<button class="project-button ${p.id === project?.id ? 'active' : ''}" data-hint="${escape(`Open ${p.name} and its prompts.`)}" data-project="${p.id}"><span class="project-symbol">◇</span><span>${escape(p.name)}${p.hidden ? ' (hidden)' : ''}</span></button>`).join('') : '<p class="hint">Create a project to start collecting ideas.</p>';
  renderDraftList();
  const assets = importedAssets(project);
  const tags = [...new Set([...assets, ...(project?.shots || [])].flatMap(a => a.tags))].sort();
  $('tag-list').innerHTML = tags.map(t => `<button class="tag ${activeTag === t ? 'active' : ''}" data-tag="${escape(t)}" aria-pressed="${activeTag === t}">#${escape(t)}</button>`).join('');
  $('tag-empty').hidden = Boolean(tags.length); $('clear-tag').hidden = !activeTag;

}
let libraryVisibleLimit = 48, libraryFilterKey = '';
function renderAssets() {
  const query = $('search').value.toLowerCase().trim();
  const showingElements = folder === 'elements';
  $('asset-grid').hidden = showingElements; $('element-management').hidden = !showingElements;
  for (const id of ['new-library-element', 'hide-library-element', 'element-hidden-controls']) $(id).hidden = !showingElements;
  for (const id of ['import-assets', 'hide-asset', 'import-human-assets', 'open-library', 'asset-filters']) $(id).hidden = showingElements;
  document.querySelector('.asset-tag-filters').hidden = true;
  $('elements-tab').classList.toggle('active', showingElements); $('elements-tab').setAttribute('aria-pressed', showingElements);
  $('assets-tab').classList.toggle('active', !showingElements); $('assets-tab').setAttribute('aria-pressed', !showingElements);
  $('element-count').textContent = reusableElements.filter(e => !e.hidden || $('show-hidden-elements').checked).length;
  $('search').placeholder = showingElements ? 'Search elements…' : 'Search assets…';
  $('search').setAttribute('aria-label', showingElements ? 'Search elements' : 'Search assets');
  const asset = previewAsset();
  $('hide-asset').disabled = !asset;
  $('hide-asset').textContent = asset && (asset.human ? project?.hiddenHumanAssets?.includes(asset.id) : asset.hidden) ? 'Unhide' : 'Hide';
  if (showingElements) { $('asset-count').textContent = importedAssets(project).filter(a => !a.hidden).length + libraryAssets.filter(a => !project?.hiddenHumanAssets?.includes(a.id)).length; renderElementLibrary(); return; }
  const filterKey = JSON.stringify([project?.id,query,...['filter-local','filter-human','filter-images','filter-video','filter-audio','show-hidden-assets'].map(id=>$(id).checked)]);
  if (filterKey !== libraryFilterKey) { libraryFilterKey = filterKey; libraryVisibleLimit = 48; }
  const showHidden = $('show-hidden-assets').checked;
  const typeEnabled = type => $(type === 'Image' ? 'filter-images' : type === 'Video' ? 'filter-video' : 'filter-audio').checked;
  const locals = $('filter-local').checked ? importedAssets(project).filter(a => (showHidden || !a.hidden) && typeEnabled(a.mime.startsWith('image/') ? 'Image' : a.mime.startsWith('video/') ? 'Video' : 'Audio') && `${a.name} ${a.tags.join(' ')}`.toLowerCase().includes(query)) : [];
  const humans = $('filter-human').checked ? libraryAssets.filter(a => (showHidden || !project?.hiddenHumanAssets?.includes(a.id)) && typeEnabled(a.type) && a.name.toLowerCase().includes(query)) : [];
  $('asset-count').textContent = locals.length + humans.length;
  const visibleLocals = libraryPage(locals,libraryVisibleLimit), visibleHumans = libraryPage(humans,Math.max(0,libraryVisibleLimit-visibleLocals.length));
  let gridMarkup = visibleLocals.map(item => `<button class="asset-card ${selected === item.id ? 'selected' : ''}" data-asset="${item.id}" draggable="true" aria-label="Select ${escape(item.name)}"><div class="asset-thumb">${item.mime.startsWith('image/') ? `<img loading="lazy" decoding="async" src="${assetUrl(item)}" alt="">` : item.mime.startsWith('video/') ? '<span class="media-icon" aria-label="Video">▶</span>' : '<span class="media-icon">♫</span>'}<span class="badge">${item.hidden ? 'HIDDEN' : item.generation ? 'GENERATION' : 'LOCAL'}</span></div><div class="asset-card-body"><strong>${escape(item.name)}</strong>${inPromptBadge(item.id)}<p>${escape(item.tags.map(t => '#' + t).join('  ') || item.mime.split('/')[0].toUpperCase())}</p></div></button>`).join('') + visibleHumans.map(a => `<button class="asset-card ${selectedHumanAsset === a.id ? 'selected' : ''}" data-human-asset="${escape(a.id)}" draggable="true" aria-label="Select ${escape(a.name)}"><div class="asset-thumb">${a.type === 'Image' ? `<img loading="lazy" decoding="async" draggable="false" src="${escape(a.preview)}" alt="">` : `<span class="media-icon">${a.type === 'Audio' ? '♫' : '▶'}</span>`}${realHumanBadge()}<span class="badge">REAL HUMAN${project?.hiddenHumanAssets?.includes(a.id) ? ' · HIDDEN' : ''}</span></div><div class="asset-card-body"><strong>${escape(a.name)}</strong>${inPromptBadge(a.id, 'human')}<p>${escape(a.type)} · Active</p></div></button>`).join('');
  if ($('filter-human').checked && (humanLoading || humanError)) gridMarkup += `<p class="hint" role="${humanError ? 'alert' : 'status'}">${humanError ? escape(humanError) : 'Loading Real Human assets…'}</p>`;
  if (!locals.length && !humans.length && !humanLoading && !humanError) gridMarkup = '<div class="library-empty"><p class="library-info">No matching assets.</p><p class="library-instructions">Import media or Real Human assets, or adjust the filters.</p></div>';
  if (locals.length + humans.length > libraryVisibleLimit) gridMarkup += `<button type="button" class="quiet" data-load-more-assets>Show more assets (${Math.min(libraryVisibleLimit,locals.length+humans.length)} of ${locals.length+humans.length})</button>`;
  if ($('asset-grid')._markup !== gridMarkup) { $('asset-grid').innerHTML = gridMarkup; $('asset-grid')._markup = gridMarkup; }
}

function openAssetPreview(asset, url) {
  if (!asset || !url) return;
  $('asset-preview-title').textContent = asset.name || 'Asset preview';
  $('asset-preview-media').innerHTML = asset.mime?.startsWith('image/') ? `<img src="${escape(url)}" alt="${escape(asset.name)}">` : asset.mime?.startsWith('video/') ? `<video src="${escape(url)}" controls playsinline></video>` : `<audio src="${escape(url)}" controls></audio>`;
  $('asset-preview-dialog').showModal();
}
function updateAssetCardSelection() {
  document.querySelectorAll('#asset-grid [data-asset], #asset-grid [data-human-asset]').forEach(card=>card.classList.toggle('selected',card.dataset.asset===selected || card.dataset.humanAsset===selectedHumanAsset));
  const asset=previewAsset();$('hide-asset').disabled=!asset;
  $('hide-asset').textContent=asset&&(asset.human?project?.hiddenHumanAssets?.includes(asset.id):asset.hidden)?'Unhide':'Hide';
}
function previewAsset() {
  if (selectedHumanAsset) {
    const human = libraryAssets.find(a => a.id === selectedHumanAsset);
    return human ? { ...human, mime: { Image: 'image/png', Video: 'video/mp4', Audio: 'audio/mpeg' }[human.type], tags: [], human: true } : null;
  }
  return project?.assets.find(a => a.id === selected);
}
function mediaInfoKey(asset) { return (asset.human ? 'human:' : 'local:') + asset.id; }
function renderMediaDimensions(asset) {
  const dimensions = mediaDimensions.get(mediaInfoKey(asset));
  const hasSize = dimensions?.width > 0 && dimensions?.height > 0;
  $('asset-resolution').textContent = hasSize ? `${dimensions.width} × ${dimensions.height}` : asset.mime.startsWith('audio/') ? 'Not applicable' : 'Loading…';
  let ratio = '—';
  if (hasSize) {
    const gcd = (a, b) => b ? gcd(b, a % b) : a;
    const divisor = gcd(dimensions.width, dimensions.height);
    ratio = `${dimensions.width / divisor}:${dimensions.height / divisor}`;
  }
  $('asset-ratio').textContent = ratio;
  $('preview-format').textContent = hasSize ? `${dimensions.width} × ${dimensions.height} · ${ratio}` : '';
}
function renderPreview() {
  const asset = previewAsset();
  $('preview').hidden = !asset;
  $('preview').classList.toggle('has-media', Boolean(asset));
  $('preview-label').textContent = asset ? asset.name : 'PREVIEW';
  $('preview-content').innerHTML = '';
  $('preview-bottom').hidden = true;
  renderInspector();
  if (!asset) return;
  const url = asset.human ? asset.preview : assetUrl(asset);
  $('preview-content').innerHTML = asset.mime.startsWith('image/') ? `<img src="${escape(url)}" alt="${escape(asset.name)}">` : asset.mime.startsWith('video/') ? `<video src="${escape(url)}" controls playsinline></video>` : `<audio src="${escape(url)}" controls></audio>`;
  const media = $('preview-content').firstElementChild;
  if (asset.human) $('preview-content').insertAdjacentHTML('beforeend', realHumanBadge());
  const update = () => {
    const width = media.naturalWidth || media.videoWidth, height = media.naturalHeight || media.videoHeight;
    if (width && height) mediaDimensions.set(mediaInfoKey(asset), { width, height });
    if (previewAsset() && mediaInfoKey(previewAsset()) === mediaInfoKey(asset)) renderMediaDimensions(asset);
  };
  media.addEventListener(asset.mime.startsWith('image/') ? 'load' : 'loadedmetadata', update);
  media.addEventListener('error', () => { if (previewAsset() && mediaInfoKey(previewAsset()) === mediaInfoKey(asset)) { $('asset-resolution').textContent = 'Unavailable'; $('asset-ratio').textContent = '—'; } });
  update();
}
function renderInspector() {
  const asset = previewAsset();
  $('asset-inspector').hidden = !asset || elementEditorOpen;
  $('asset-selection-empty').hidden = Boolean(asset) || elementEditorOpen;
  if (!asset) return;
  $('asset-name').value = asset.name; $('asset-name').readOnly = Boolean(asset.human);
  $('asset-tags').value = asset.tags.join(', '); $('asset-tags-label').hidden = Boolean(asset.human); $('save-asset').hidden = Boolean(asset.human);
  $('download-asset').href = asset.human ? asset.preview : assetUrl(asset) + '?download';
  $('use-reference').disabled = !asset.human && !/^(image|video|audio)\//.test(asset.mime);
  $('use-reference').title = 'Create an element from this asset';
  $('reuse-prompt').hidden = !asset.generation;
  $('asset-details').textContent = asset.human ? `${asset.type} · Real Human · Active` : `${(asset.size / 1024 / 1024).toFixed(2)} MB · ${asset.mime.split('/')[1].toUpperCase()} · ${new Date(asset.createdAt).toLocaleDateString()}`;
  renderMediaDimensions(asset);
}
function sourcePreview(source) { if (source?.type === 'element') return `/api/element-library/${source.elementId}/asset?version=${source.elementVersionId}&asset=${source.assetId}`; return source?.type === 'human' ? `/api/library/${encodeURIComponent(source.assetId)}/preview` : source?.assetId ? projectUrl(`/assets/${source.assetId}/file`, source.projectId) : ''; }
function bindingSource(alias) { return { elementId: alias.elementId, elementVersionId: alias.elementVersionId, type: alias.source || 'local', projectId: alias.sourceProjectId || project.id, assetId: alias.assetId, name: alias.name || project.assets.find(a => a.id === alias.assetId)?.name || alias.assetId, mediaType: alias.mediaType || 'Image' }; }
const referenceStatusIcons = {
  Image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8" cy="8" r="1"/><path d="m3 17 6-6 4 4 3-3 5 5"/>',
  Video: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="m10 8 6 4-6 4Z"/>',
  Audio: '<path d="M9 18V5l11-2v13M9 8l11-2"/><ellipse cx="6" cy="18" rx="3" ry="3"/><ellipse cx="17" cy="16" rx="3" ry="3"/>',
  empty: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M8 12h8M12 8v8"/>',
  element: '<path d="m12 3 10 5-10 5L2 8Zm-9 9 9 5 9-5M3 16l9 5 9-5"/>',
  sections: '<path d="M5 3h14v18H5ZM8 7h8M8 11h8M8 15h5"/>'
};
function linkedContentHint(linked) {
  return linked ? 'Linked: this content is stored in the element. Editing here updates the element; element edits update this prompt. Click to keep a prompt-only copy.' : 'Unlinked: edits stay in this prompt and leave the element unchanged. Click to link and store this content in the element.';
}
let hintTarget = null;
function hideHint() { $('ui-hint').hidden = true; hintTarget = null; }
function showHint(target) {
  if (!target) { hideHint(); return; }
  hintTarget = target;
  const hint = $('ui-hint'); hint.textContent = target.dataset.hint; hint.hidden = false;
  const rect = target.getBoundingClientRect(), width = hint.offsetWidth, height = hint.offsetHeight;
  hint.style.left = Math.max(8, Math.min(window.innerWidth - width - 8, rect.left + rect.width / 2 - width / 2)) + 'px';
  hint.style.top = Math.max(8, rect.top >= height + 16 ? rect.top - height - 8 : Math.min(window.innerHeight - height - 8, rect.bottom + 8)) + 'px';
}
document.addEventListener('pointerover', e => { const target = e.target.closest('[data-hint]'); if (target !== hintTarget) showHint(target); });
document.addEventListener('pointerout', e => { if (hintTarget && !hintTarget.contains(e.relatedTarget)) hideHint(); });
document.addEventListener('focusin', e => showHint(e.target.closest('[data-hint]')));
document.addEventListener('focusout', hideHint);
document.addEventListener('pointerdown', hideHint, true);
document.addEventListener('scroll', hideHint, true);
window.addEventListener('resize', hideHint);
document.addEventListener('keydown', e => { if (e.key === 'Escape') hideHint(); });
function referenceStatusMarkup(alias) {
  const status = promptReferenceStatus(project.draft, alias);
  const description = `${status.media || 'No media'} · ${status.element ? 'Reusable element' : 'Direct asset'} · ${status.role ? 'Reference role' : 'No reference role'} · ${status.sections} prompt section${status.sections === 1 ? '' : 's'}`;
  const icon = name => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">${referenceStatusIcons[name]}</svg>`;
  const item = (active, hint, content) => `<span class="reference-status-item ${active ? 'active' : ''}" tabindex="0" role="img" aria-label="${escape(hint)}" data-hint="${escape(hint)}">${content}</span>`;
  return `<div class="reference-status" role="group" aria-label="${escape(description)}">${item(status.media, status.media ? `${status.media} asset used as a reference in this prompt.` : status.element ? 'Text-only element: contributes prompt content without a media reference.' : 'No media assigned. Drop an image, video, or sound onto this reference.', icon(status.media || 'empty'))}${item(status.element, status.element ? 'Reusable element: its asset and linked prompt content come from the element.' : 'Direct asset: this reference is not backed by a reusable element.', icon('element'))}${item(status.role, status.role ? 'Reference role: this reference contributes a description to REFERENCE ROLES.' : 'This reference has no reference role in the prompt.', 'R')}${item(status.sections, status.sections ? `${status.sections} additional prompt section${status.sections === 1 ? '' : 's'} contributed by this reference.` : 'This reference contributes no additional prompt sections.', icon('sections') + `<small>${status.sections}</small>`)}</div>`;

}
function updateReferenceStatuses() {
  document.querySelectorAll('#prompt-assets [data-element-id]').forEach(tile => {
    const alias = project.draft.assetAliases.find(a => a.id === tile.dataset.elementId);
    const strip = tile.querySelector('.reference-status');
    if (alias && strip) strip.outerHTML = referenceStatusMarkup(alias);
  });
}
function realHumanBadge() {
  return '<span class="real-human-badge" tabindex="0" role="img" aria-label="Real Human asset" data-hint="Authorized asset from the Real Human library.">RH</span>';
}
function isHumanReference(alias) {
  if (alias.source === 'human') return true;
  if (alias.source !== 'element') return false;
  if ('elementAssetSource' in alias) return alias.elementAssetSource === 'human';
  const element = reusableElements.find(e => e.id === alias.elementId);
  return element?.asset?.id === alias.assetId && element.asset.source?.type === 'human';
}
let referenceTrayCollapsed = localStorage.getItem('studio-reference-collapsed') === 'true';
let referenceTrayExpanded = localStorage.getItem('studio-reference-expanded') === 'true';
function renderReferenceDock() {
  const snapshot = workspaceMode === 'generations';
  $('prompt-asset-panel').hidden = snapshot;
  $('element-drop-bucket').hidden = workspaceMode !== 'assets';
  $('prompt-reference-actions').hidden = snapshot;
  $('prompt-reference-content').hidden = snapshot;
  $('generation-reference-tray').hidden = !snapshot;
  $('reference-tray-body').hidden = referenceTrayCollapsed;
  $('reference-tray-toggle').textContent = referenceTrayCollapsed ? 'Show references' : 'Collapse';
  $('reference-tray-toggle').setAttribute('aria-expanded', String(!referenceTrayCollapsed));
  $('prompt-asset-panel').dataset.expanded = String(referenceTrayExpanded);
  $('reference-tray-expand').textContent = referenceTrayExpanded ? 'Compact previews' : 'Larger previews';
  $('reference-tray-expand').setAttribute('aria-pressed', String(referenceTrayExpanded));
  $('reference-tray-expand').hidden = referenceTrayCollapsed;
  $('shot-title').readOnly = snapshot;
  for (const id of ['open-variables', 'open-templates', 'generate']) $(id).hidden = workspaceMode !== 'composer';
}
function revealReferenceDock() {
  referenceTrayCollapsed = false;
  localStorage.setItem('studio-reference-collapsed', 'false');
  renderReferenceDock();
}
function inPromptBadge(id, source = 'local') {
  return project?.draft.assetAliases.some(a => source === 'element' ? a.elementId === id : a.assetId === id && (a.source || 'local') === source) ? '<span class="asset-in-prompt">In prompt</span>' : '';
}
function updateAssetBadges() {
  document.querySelectorAll('#asset-grid [data-asset], #asset-grid [data-human-asset], #element-library-grid [data-library-element]').forEach(card => {
    const badge = inPromptBadge(card.dataset.asset || card.dataset.humanAsset || card.dataset.libraryElement, card.dataset.libraryElement ? 'element' : card.dataset.humanAsset ? 'human' : 'local');
    const current = card.querySelector('.asset-in-prompt');
    if (!badge) current?.remove();
    else if (!current) card.querySelector('.asset-card-body strong')?.insertAdjacentHTML('afterend', badge);
  });
}
function referenceFilenameMarkup(alias, source) {
  return alias.assetId ? `<div class="reference-filename" tabindex="0" aria-label="Attached file: ${escape(source.name)}"><span>${escape(source.name)}</span></div>` : '';
}
function prepareFilenameScroll(filename) {
  const text = filename.querySelector('span');
  const padding = parseFloat(getComputedStyle(filename).paddingLeft) + parseFloat(getComputedStyle(filename).paddingRight);
  const overflow = Math.max(0, text.getBoundingClientRect().width - filename.clientWidth + padding);
  filename.style.setProperty('--filename-overflow', `${overflow}px`);
  filename.style.setProperty('--filename-duration', `${Math.max(3, overflow / 30 + 2)}s`);
  filename.classList.toggle('is-overflowing', overflow > 1);
}
document.addEventListener('pointerover', event => {
  const preview = event.target.closest('#prompt-assets .element-thumbnail');
  if (!preview || preview.contains(event.relatedTarget)) return;
  const filename = preview.querySelector('.reference-filename');
  if (filename) prepareFilenameScroll(filename);
});
document.addEventListener('focusin', event => {
  const filename = event.target.closest('#prompt-assets .reference-filename');
  if (filename) prepareFilenameScroll(filename);
});
function renderReferences() {
  $('add-element').disabled = !project;
  const tray = $('prompt-assets'), nextTiles = document.createElement('template');
  nextTiles.innerHTML = (project?.draft.assetAliases || []).map((alias, i) => {
    const source = bindingSource(alias);
    return `<article tabindex="0" aria-label="Reference @${escape(alias.id)}" class="prompt-asset simple-element ${selectedElement === alias.id ? 'selected' : ''}" data-alias="${i}" data-reference-key="${escape(JSON.stringify([alias, source.name, promptReferenceStatus(project.draft, alias)]))}" data-element-id="${escape(alias.id)}"><div class="element-thumbnail" data-element-drop tabindex="0" aria-label="Drop asset for @${escape(alias.id)}">${alias.assetId ? source.mediaType === 'Image' ? `<img src="${sourcePreview(source)}" alt="${escape(source.name)}">` : source.mediaType === 'Video' ? `<video src="${sourcePreview(source)}#t=0.1" preload="metadata" muted playsinline></video>` : '<span class="media-icon">♫</span>' : alias.elementId ? '<span>Text element</span>' : '<span>+ Drop asset</span>'}${alias.assetId && isHumanReference(alias) ? realHumanBadge() : ''}${referenceFilenameMarkup(alias,source)}</div>${referenceStatusMarkup(alias)}<label class="element-name"><span>@</span><input data-element-name value="${escape(alias.id)}" aria-label="Element name" maxlength="48"></label></article>`;
  }).join('');
  // Reuse unchanged media tiles: attaching a reference must not restart every
  // video decoder, discard keyboard focus, or reset the horizontal scroll.
  const existing = new Map([...tray.querySelectorAll('[data-element-id]')].map(tile => [tile.dataset.elementId, tile]));
  const retained = new Set();
  for (const [index, next] of [...nextTiles.content.children].entries()) {
    const current = existing.get(next.dataset.elementId);
    const tile = current?.dataset.referenceKey === next.dataset.referenceKey ? current : next;
    tile.dataset.alias = String(index); retained.add(tile);
    if (tray.children[index] !== tile) tray.insertBefore(tile, tray.children[index] || null);
  }
  for (const tile of [...tray.children]) if (!retained.has(tile)) tile.remove();
  tray.querySelectorAll('.reference-loading-overlay').forEach(overlay => overlay.remove());
  if (pendingPromptElements && pendingPromptElements.projectId === project?.id && pendingPromptElements.draftId === activeDraft?.id) {
    const spinner = '<span class="generation-spinner" aria-hidden="true"></span><span>Adding…</span>';
    if (pendingPromptElements.targetId) {
      const tile = [...$('prompt-assets').querySelectorAll('[data-element-id]')].find(t => t.dataset.elementId === pendingPromptElements.targetId);
      tile?.insertAdjacentHTML('beforeend', `<div class="reference-loading-overlay" role="status">${spinner}</div>`);
    } else {
      $('prompt-assets').insertAdjacentHTML('beforeend', pendingPromptElements.ids.filter(id => !project.draft.assetAliases.some(a => a.elementId === id)).map(id => {
        const element = reusableElements.find(e => e.id === id);
        return `<article class="prompt-asset simple-element reference-loading" aria-busy="true" aria-label="Adding ${escape(element?.name || 'element')}"><div class="element-thumbnail" role="status">${spinner}</div><div class="reference-status-space"></div><div class="reference-loading-name">@${escape(element?.referenceId || 'element')}</div></article>`;
      }).join(''));
    }
  }
  updateElementSelection(); renderReferenceDock(); updateAssetBadges();
}
function updateElementSelection() {
  if (!project?.draft.assetAliases.some(a => a.id === selectedElement)) selectedElement = null;
  $('delete-element').disabled = !selectedElement;
  const alias = project?.draft.assetAliases.find(a => a.id === selectedElement);
  $('edit-prompt-element').disabled = alias?.source !== 'element';
  document.querySelectorAll('[data-element-id]').forEach(tile => tile.classList.toggle('selected', tile.dataset.elementId === selectedElement));
  renderReferenceHighlights();
}
function highlightedReferenceIds() {
  if (selectedElement) return new Set([selectedElement]);
  return new Set((project?.draft.assetAliases || []).filter(a => selectedHumanAsset ? a.source === 'human' && a.assetId === selectedHumanAsset : selected && a.source !== 'human' && (!a.sourceProjectId || a.sourceProjectId === project.id) && a.assetId === selected).map(a => a.id));
}
let dockFocusedReference = null;
let hoveredReferenceId = null, referencePointerFrame = null, referencePointer = null;
function updatePromptReferenceFocus() {
  if (workspaceMode !== 'composer' || $('prompt-composer').hidden) return;
  const input = document.activeElement;
  const cursorId = input?.matches('#prompt-sections [data-section-text], #prompt-sections [data-section-title]') ? referenceIdAt(input.value, input.selectionStart) : null;
  const id = hoveredReferenceId || cursorId;
  const box = input?.matches('#prompt-sections [data-section-text], #prompt-sections [data-section-title]') ? input.closest('[data-section]') : null;
  const section = box && project?.draft.sections?.[Number(box.dataset.section)];
  document.querySelectorAll('#prompt-sections [data-section]').forEach(row => {
    row.classList.toggle('section-editing', row === box);
    const linkedSection = project?.draft.sections?.[Number(row.dataset.section)];
    const linkedOwner = sectionOwner(linkedSection);
    row.classList.toggle('section-reference-selected', Boolean(selectedElement && linkedOwner?.id === selectedElement && linkedOwner.elementLinked !== false && linkedSection.elementLinked !== false));
  });
  const owner = section && sectionOwner(section);
  const ownerId = owner?.elementLinked !== false && section?.elementLinked !== false ? owner?.id : null;
  document.querySelectorAll('#prompt-assets [data-element-id]').forEach(tile => tile.classList.toggle('reference-active', (tile.dataset.elementId === id || tile.dataset.elementId === ownerId) && tile.dataset.elementId !== selectedElement));
  const focused = id || ownerId;
  if (focused && focused !== dockFocusedReference && workspaceMode === 'composer' && !referenceTrayCollapsed) {
    const tray = $('prompt-assets'), tile = [...tray.querySelectorAll('[data-element-id]')].find(el => el.dataset.elementId === focused);
    if (tile) {
      const bounds = tray.getBoundingClientRect(), card = tile.getBoundingClientRect();
      if (card.left < bounds.left) tray.scrollLeft -= bounds.left - card.left + 3;
      else if (card.right > bounds.right) tray.scrollLeft += card.right - bounds.right + 3;
    }
  }
  dockFocusedReference = focused;
  document.querySelectorAll('.reference-highlight mark, .reference-highlight .reference-mention').forEach(token => token.classList.toggle('reference-engaged', token.textContent === '@' + id));
}
function hoverPromptReference(event) {
  referencePointer = { editor: event.target.closest('.reference-editor'), x: event.clientX, y: event.clientY };
  if (referencePointerFrame !== null) return;
  referencePointerFrame = requestAnimationFrame(() => {
    referencePointerFrame = null;
    const { editor, x, y } = referencePointer;
    hoveredReferenceId = null;
    const variable = [...(editor?.querySelectorAll('.prompt-variable') || [])].find(token => [...token.getClientRects()].some(r => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom));
    if (variable) showHint(variable);
    else if (hintTarget?.matches('.prompt-variable')) hideHint();
    for (const token of editor?.querySelectorAll('.reference-highlight mark, .reference-mention, .reference-missing') || []) {
      if ([...token.getClientRects()].some(r => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)) { hoveredReferenceId = token.textContent.slice(1); break; }
    }
    updatePromptReferenceFocus();
  });
}
function renderReferenceHighlights() {
  // Hidden editors have zero width; defer mirror measurement until Composer is visible.
  if (workspaceMode !== 'composer' || $('prompt-composer').hidden) return;
  const ids = highlightedReferenceIds();
  const knownIds = new Set((project?.draft.assetAliases || []).map(alias => alias.id));
  document.querySelectorAll('.reference-editor').forEach(editor => {
    const input = editor.querySelector('input, textarea'), mirror = editor.querySelector('.reference-highlight');
    let matched = false;
    mirror.innerHTML = input.value.split(/((?:^|[^a-zA-Z0-9_@])@[a-zA-Z0-9_][a-zA-Z0-9_-]*|(?<!\{)\{[a-zA-Z][a-zA-Z0-9_-]{0,47}\}(?!\}))/g).map(part => {
      if (/^\{[a-zA-Z][a-zA-Z0-9_-]{0,47}\}$/.test(part)) {
        matched = true;
        return `<span class="prompt-variable" data-hint="${escape(variableTooltip(project.draft, part.slice(1,-1)))}">${escape(part)}</span>`;
      }
      const mention = /^(.*)@([a-zA-Z0-9_][a-zA-Z0-9_-]*)$/s.exec(part);
      if (!mention) return escape(part);
      matched = true;
      const reference = `@${escape(mention[2])}`;
      if (!knownIds.has(mention[2])) return escape(mention[1]) + `<span class="reference-missing">${reference}</span>`;
      return escape(mention[1]) + (ids.has(mention[2]) ? `<mark>${reference}</mark>` : `<span class="reference-mention">${reference}</span>`);
    }).join('') + (input.tagName === 'TEXTAREA' ? '\n' : '');
    editor.classList.toggle('has-highlight', matched);
    if (!matched) return;
    const style = getComputedStyle(input);
    for (const property of ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'textAlign', 'textIndent', 'textTransform']) mirror.style[property] = style[property];
    mirror.style.width = input.clientWidth + parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth) + 'px';
    mirror.style.height = input.offsetHeight + 'px';
    mirror.scrollTop = input.scrollTop; mirror.scrollLeft = input.scrollLeft;
  });
  hoveredReferenceId = null;
  updatePromptReferenceFocus();
  if (hintTarget?.matches('.prompt-variable')) {
    const { editor, x, y } = referencePointer || {};
    if (editor?.isConnected) hoverPromptReference({ target: editor, clientX: x, clientY: y });
    else hideHint();
  }
}
function addEmptyElement(filename) {
  if (!project) throw new Error('Choose a project first.');
  if (project.draft.assetAliases.length >= 50) throw new Error('Use up to 50 elements per prompt.');
  let n = 1; while (project.draft.assetAliases.some(a => a.id === 'element' + n)) n++;
  const alias = { id: typeof filename === 'string' ? elementIdFromFilename(filename, project.draft.assetAliases) : 'element' + n, assetId: '', source: 'local' };
  project.draft.assetAliases.push(alias); selectedElement = alias.id; updateDraft(); renderReferences(); return alias.id;
}
function bindLocalElement(elementId, assetId) {
  const alias = project.draft.assetAliases.find(a => a.id === elementId), asset = project.assets.find(a => a.id === assetId);
  if (!alias) throw new Error('Element no longer exists.');
  if (!asset || !/^(image|video|audio)\//.test(asset.mime)) throw new Error('Drop an image, video, or audio asset.');
  Object.assign(alias, { assetId: asset.id, source: 'local', sourceProjectId: project.id, mediaType: asset.mime.startsWith('video/') ? 'Video' : asset.mime.startsWith('audio/') ? 'Audio' : 'Image', name: asset.name });
  delete alias.elementId; delete alias.elementVersionId; updateDraft(); renderReferences();
}
function bindHumanElement(elementId, assetId) {
  const alias = project.draft.assetAliases.find(a => a.id === elementId), asset = libraryAssets.find(a => a.id === assetId);
  if (!alias || !asset) throw new Error('Element or Real Human asset is no longer available.');
  Object.assign(alias, { source: 'human', assetId: asset.id, name: asset.name, mediaType: asset.type }); delete alias.sourceProjectId; delete alias.elementId; delete alias.elementVersionId;
  updateDraft(); renderReferences();
}
function dropTrayAsset(elementId, assetId, humanId) {
  const asset = humanId ? libraryAssets.find(a => a.id === humanId) : project.assets.find(a => a.id === assetId);
  if (!asset || (!humanId && !/^(image|video|audio)\//.test(asset.mime))) throw new Error('Choose an image, video or Real Human asset.');
  if (!elementId && project.draft.assetAliases.length >= 50) throw new Error('Use up to 50 elements per prompt.');
  const id = elementId || elementIdFromFilename(asset.name, project.draft.assetAliases);
  if (!elementId) project.draft.assetAliases.push({ id, assetId: '', source: 'local' });
  selectedElement = id;
  humanId ? bindHumanElement(id, humanId) : bindLocalElement(id, assetId);
}
async function loadHumanTray() {
  humanLoading = true; humanError = ''; renderAssets();
  const owner = project?.id;
  try { const items = owner ? await api(humanLibraryUrl()) : []; if (project?.id === owner) libraryAssets = items; }
  catch (error) { if (project?.id === owner) humanError = error.message; }
  finally { if (project?.id === owner) { humanLoading = false; renderSidebar(); renderAssets(); } }
}
function generationPromptDraft(prompt) {
  if (prompt.id === activeDraft?.promptId) return readDraft();
  const record = [...draftBook].reverse().find(d => d.promptId === prompt.id && d.dirty) || [...draftBook].reverse().find(d => d.promptId === prompt.id);
  const source = record ? reconcilePromptRecord(record,prompt).draft : preferredPromptSnapshot(prompt,project.jobs).draft;
  return source ? {...structuredClone(source),promptId:prompt.id,title:prompt.name} : null;
}
let generationExcludedPrompts = new Set();
function renderGenerationScope(reset = false) {
  if(reset)generationExcludedPrompts.clear();
  const select=$('generation-prompt'),active=(project?.prompts||[]).filter(isActivePrompt);
  const selected=reset ? activeDraft?.promptId || 'current-draft' : select.value;
  const options=[...active];
  const current=(project?.prompts||[]).find(p=>p.id===activeDraft?.promptId&&!p.deletedAt);
  if(current&&!options.some(p=>p.id===current.id))options.unshift(current);
  const signature=JSON.stringify([project?.id,options.map(p=>[p.id,p.name]),activeDraft?.promptId,project?.draft.title]);
  if(reset||select.dataset.options!==signature){
    select.dataset.options=signature;
    select.innerHTML=(!current?`<option value="current-draft">${escape(project?.draft.title||'Current draft')}</option>`:'')+options.map(p=>`<option value="${p.id}">${escape(p.name)}</option>`).join('');
    select.value=[...select.options].some(o=>o.value===selected)?selected:current?.id||'current-draft';
  }
  const all=$('generation-all-prompts').checked;
  const checklist=$('generation-prompt-checklist');
  checklist.hidden=!all;
  const listKey=JSON.stringify([project?.id,active.map(p=>[p.id,p.name])]);
  if(reset||checklist.dataset.key!==listKey){
    checklist.dataset.key=listKey;
    checklist.innerHTML=active.map(p=>`<label><input type="checkbox" data-generation-prompt="${p.id}" ${generationExcludedPrompts.has(p.id)?'':'checked'}><span>${escape(p.name)}</span></label>`).join('');
  }
  checklist.querySelectorAll('input').forEach(box=>box.disabled=generating);
  const targets=active.filter(p=>!generationExcludedPrompts.has(p.id));
  select.disabled=all||generating;
  if(all)$('generation-count').value='1';
  $('generation-count').disabled=all||generating;
  $('generation-scope-warning').hidden=!all;
  $('generation-scope-warning').innerHTML=`<span>Warning: this will run the checked prompts.</span><span><b class="generation-selection-number">${targets.length}</b> of <b class="generation-selection-number">${active.length}</b> active prompts selected.</span><span>One request per selected prompt.</span>`;
  $('generation-retry-count').disabled=!$('generation-retry-errors').checked||generating;
  $('generation-retry-hint').hidden=!$('generation-retry-errors').checked;
  return {all,active,targets,selected:select.value};
}
let generationPreviewKey = '', generationPreviewRequest = 0;
async function renderGenerationPreview() {
  if (!$('generation-preview').open || !$('generation-dialog').open || !project) return;
  const scope = renderGenerationScope(), draft = readDraft();
  const settings = Object.fromEntries(['provider','model','duration','ratio','resolution','audio','seed','seedMode','draftMode'].map(k=>[k,draft[k]]));
  const targets = scope.all ? scope.targets : (project.prompts || []).filter(p=>p.id===scope.selected);
  if(scope.all&&!targets.length){$('generation-preview-content').textContent='Select at least one prompt to preview.';generationPreviewRequest++;generationPreviewKey='';return;}
  const drafts = targets.length ? targets.map(p=>({...generationPromptDraft(p),...settings})) : [draft];
  const key = JSON.stringify([project.id,drafts]);
  if (key === generationPreviewKey) return;
  generationPreviewKey = key;
  const request = ++generationPreviewRequest, url = projectUrl('/prompt-preview');
  const content = $('generation-preview-content');
  content.textContent = 'Preparing preview…';
  const previews = await Promise.all(drafts.map(async value => {
    try {
      const payload = await api(url,'POST',value);
      return {title:value.title,text:payload.prompt ?? payload.content?.find(c=>c.type==='text')?.text ?? ''};
    } catch (error) { return {title:value.title,error:error.message}; }
  }));
  if (request !== generationPreviewRequest) return;
  content.innerHTML = previews.map(p=>`<section>${previews.length>1?`<h3>${escape(p.title || 'Untitled prompt')}</h3>`:''}${p.error?`<p class="error-message">${escape(p.error)}</p>`:`<pre>${escape(p.text)}</pre>`}</section>`).join('');
}
function renderGenerate() {
  void renderGenerationPreview();
  const scope=renderGenerationScope();
  const selectedPrompt=(project?.prompts||[]).find(p=>p.id===scope.selected);
  const selectedDraft=selectedPrompt ? generationPromptDraft(selectedPrompt) : project?.draft;
  const ready=scope.all ? scope.targets.length>0 : Boolean(selectedDraft?.prompt?.trim()||selectedDraft?.sections?.some(s=>s.text.trim()));
  $('generate').disabled = !project || generating || (!ready && !scope.active.length);
  $('generate').textContent = generating ? 'Submitting…' : 'Generate video ↗';
  const retries=$('generation-retry-errors').checked?Number($('generation-retry-count').value):0;
  const invalidRetries=$('generation-retry-errors').checked&&(!Number.isInteger(retries)||retries<1||retries>5);
  const seedSupported = chosenProvider()?.id !== 'higgsfield' && chosenModel()?.supportsSeed !== false;
  if (!seedSupported) $('seed-mode').value = 'random';
  const mode = $('seed-mode').value, seedCount = scope.all ? 1 : Number($('generation-count').value);
  const seedState = seedSequence(mode, $('seed').value, seedCount);
  $('seed-mode').disabled = !project || !seedSupported;
  $('seed-value-row').hidden = ['random','provider-random'].includes(mode) || !seedSupported;
  $('seed-error').textContent = seedSupported ? seedState.error : '';
  $('seed-error').hidden = !seedSupported || seedState.valid;
  $('seed').setAttribute('aria-invalid', String(seedSupported && !seedState.valid));
  $('seed-hint').textContent = seedSupported ? mode === 'provider-random' ? 'The service chooses a random seed for each take. Its seed may not be returned, so exact seed replay may be unavailable.' : mode === 'random' ? 'DAMAGE chooses and records a concrete random seed for every take.' : mode === 'sequence' && seedState.valid ? `Seeds ${seedState.value}–${seedState.value + seedCount - 1}.${scope.all ? ' Each prompt starts at the same seed.' : ''} Each take records its seed.` : mode === 'fixed' ? 'Every take uses this same seed. Each take records it.' : 'Enter a starting seed for the sequence.' : `Seed selection is unavailable for ${chosenProvider()?.name || 'this service'} / ${chosenModel()?.name || 'this model'}.`;
  $('provider-state').textContent = chosenProvider()?.connected
    ? chosenProvider().name+' key configured. Access and balance are unverified.'
    : 'Estimate only. Add a service key in settings to generate.';
  $('submit-generation').disabled = !ready || generating || !chosenProvider()?.connected || invalidRetries || (seedSupported && !seedState.valid);
  const initial=scope.all?scope.targets.length:Number($('generation-count').value);
  if (project) {
    const settings = readDraft();
    const targets = scope.all ? scope.targets.map(generationPromptDraft) : [selectedDraft || settings];
    const entries = targets.map(d=>({draft:{...d,provider:settings.provider,model:settings.model,resolution:settings.resolution,
      duration:settings.duration,draftMode:settings.draftMode},count:seedCount}));
    if (showQuote(project,entries,invalidRetries ? 0 : retries)) $('submit-generation').disabled = true;
  }
  $('generation-total-hint').textContent=`${initial} initial request${initial===1?'':'s'}${retries&&!invalidRetries?`; up to ${initial*(1+retries)} attempts including retries`:''}.`;
  const count = Number($('generation-count').value);
  $('submit-generation').textContent = scope.all && !generating ? `Generate ${scope.targets.length} video${scope.targets.length===1?'':'s'}` : generating ? 'Submitting…' : count > 1 ? `Generate ${count} ${$('draft-mode').checked ? '480p drafts' : 'videos'}` : $('draft-mode').checked ? 'Generate 480p draft' : 'Generate video';
  $('draft-mode-row').hidden = !chosenModel()?.supportsDraft;
  $('draft-mode').disabled = !project || generating || !chosenModel()?.supportsDraft;
  $('generation-billing-hint').textContent = chosenProvider()?.id === 'higgsfield' || chosenModel()?.supportsSeed === false ? 'Each request is billed separately. Seed selection is unavailable for this model.' : 'Each request is billed separately. DAMAGE-chosen seeds are recorded per take; service-chosen seeds may be unavailable.';
  if (chosenProvider()?.id === 'higgsfield') $('model-hint').textContent = 'Text or image, video and WAV references · 4–30s · BytePlus Real Human IDs are not transferable';
  if (chosenProvider()?.id === 'runway') $('model-hint').textContent = chosenModel()?.id === 'seedance2_5' ? 'Seedance 2.5 · 4–30s · 480p / 720p / 1080p · Image, video and audio references · Local media only' : chosenModel()?.id === 'kling_4' ? 'Text to video · 3–30s · 720p / 1080p · Audio always on · Media references unavailable in DAMAGE for this model' : 'One first-frame PNG/JPEG/WebP, 10 MB max · Turbo requires an image · Text-only: 16:9 or 9:16 · Silent video · 1,000-character prompt limit';
  $('import-human-assets').disabled = !project; $('open-library').disabled = !project;
  $('import-assets').disabled = !project; $('export-payload').disabled = !ready;
  for (const id of ['shot-title', 'shot-tags', 'provider', 'model', 'duration', 'resolution', 'ratio', 'audio', 'seed', 'add-section']) $(id).disabled = !project;
  $('audio').disabled = !project || chosenModel()?.audio === false || chosenModel()?.audioRequired;
  $('seed').disabled = !project || !seedSupported || mode === 'random';
  $('resolution').disabled = !project || $('draft-mode').checked;
}
const generationLayoutObserver = new ResizeObserver(() => fitGenerationGroups());
function fitGenerationGroups() {
  const list = $('jobs').querySelector('.generation-batch-list');
  if (!list?.clientHeight) return;
  const groups = [...list.querySelectorAll('.generation-status-group')];
  const open = groups.filter(g => g.classList.contains('open'));
  const headerHeight = g => g.querySelector('.generation-status-heading').getBoundingClientRect().height;
  const headers = groups.reduce((sum,g) => sum + headerHeight(g), 0);
  const available = list.clientHeight - headers;
  const demands = open.map(g => [...g.querySelector('.generation-status-items').children].reduce((sum,row) => sum + row.getBoundingClientRect().height, 0));
  const overflow = list.classList.contains('by-prompt') && headers + open.length * 24 > list.clientHeight;
  list.classList.toggle('headers-overflow',overflow);
  const heights = overflow ? demands : statusListHeights(demands, available);
  groups.forEach(g => { g.style.flex = `0 0 ${headerHeight(g) + (g.classList.contains('open') ? heights[open.indexOf(g)] : 0)}px`; });
}

let historyProjectId = null;
let takeDetailsTab = 'video';
function showTakeDetailsTab(name) {
  takeDetailsTab = name;
  const panels = {video:'generation-video',prompt:'executed-prompt-panel',references:'generation-references-panel',variables:'generation-variables-panel'};
  for (const [key,id] of Object.entries(panels)) $(id).hidden = key !== name;
  document.querySelectorAll('[data-take-details-tab]').forEach(button => { button.setAttribute('aria-selected',String(button.dataset.takeDetailsTab===name)); button.tabIndex = button.dataset.takeDetailsTab===name ? 0 : -1; });
  if (name !== 'video') $('generation-video').querySelector('video')?.pause();
}

let generationRevisions = new Map(), latestSubmissionIds = new Set();
function renderGenerationRow(j, isSelected = selectedJob === j.id) {
  const upscale = upscaleState(j, project.jobs), status = takeReviewStatus(j);
  const statusText = status.label === 'Failed Review' ? `Failed${status.reason ? ': ' + status.reason : ''}` : status.label;
  const revision = generationRevisions.get(j.id), version = revision?.label || '—';
  return `<article class="job generation-row ${isSelected ? 'selected' : ''} ${upscale ? 'upscaled' : ''} ${latestSubmissionIds.has(j.id) ? '' : 'earlier-submission'}" data-job-row="${j.id}"><button class="take-select" data-view-job="${j.id}" aria-pressed="${isSelected}"><strong class="take-title">${version}${j.favorite ? ' ★' : ''}${upscale ? `<small class="upscale-label">1080p</small>` : ''}</strong><span class="take-number">${revision?.take || 1}</span><span class="take-status-line"><span class="take-status" data-tone="${status.tone}">${status.label === 'Checking pitch' ? '<i class="generation-spinner" aria-hidden="true"></i> ' : ''}${escape(statusText)}</span></span><span class="take-settings">${escape([j.draft.duration ? j.draft.duration + 's' : null,j.draft.resolution,j.draft.ratio].filter(Boolean).join(' · '))}</span><time class="take-date" datetime="${escape(j.createdAt)}">${escape(new Date(j.createdAt).toLocaleString())}</time></button></article>`;
}
async function markTakeInspected(id) {
  const owner=project.id,job=project.jobs.find(j=>j.id===id);if(!job)return;
  const saved=await api(projectUrl('/jobs/'+id,owner),'PATCH',{inspected:true});
  if(project?.id===owner){Object.assign(job,saved);renderDraftList();}
}
function currentPromptJobs() {
  return jobsForPrompt(jobsForActivePrompts(project?.jobs || [], project?.prompts || []), activeDraft ? {promptId:activeDraft.promptId,title:activeDraft.draft.title} : null);
}
function openGenerationHistory(key) {
  const prompt = promptsInGeneration(currentPromptJobs()).find(p=>p.id===key);
  if (!prompt) return;
  reviewUI.flush(); historyProjectId = project.id; generationRevisions = promptTakeRevisions(project.jobs); latestSubmissionIds = latestSubmissionTakeIds(currentPromptJobs());
  $('generation-history-title').textContent = `Take history · ${prompt.current.draft.title || 'Untitled prompt'}`;
  $('generation-history-count').textContent = `${prompt.previous.length+1} generations · newest first`;
  $('generation-history-list').innerHTML = `<div class="generation-history-columns">${['Version','Take','Status','Settings','Generated'].map(label=>`<span>${label}</span>`).join('')}</div>` + [prompt.current,...prompt.previous].map(j=>renderGenerationRow(j)).join('');
  $('generation-history-dialog').showModal();
  const body = $('generation-history-dialog').querySelector('.dialog-panel-body');
  body.scrollTop = 0; body.scrollLeft = 0;
}
function renderJobs() {
  const previousProject = $('jobs').dataset.project;
  const previousGroupScroll = new Map([...$('jobs').querySelectorAll('[data-status-items]')].map(e=>[e.dataset.statusItems,e.scrollTop]));
  const previousListScroll = $('jobs').querySelector('.generation-batch-list')?.scrollTop || 0;
  const jobs = currentPromptJobs(), prompts = promptsInGeneration(jobs);
  latestSubmissionIds = latestSubmissionTakeIds(jobs);
  generationRevisions = promptTakeRevisions(project?.jobs || []);
  const scope = `${project?.id || ''}:${activeDraft?.promptId || ''}`;
  $('jobs').dataset.project = scope;
  const seenKey = 'damage-generation-notifications:' + project?.id;
  const seen = JSON.parse(localStorage.getItem(seenKey) || '{}');
  const notificationState = job => JSON.stringify([job.status, job.assetId || '', job.error || '']);
  if (workspaceMode === 'generations') {
    for (const job of jobs) if (job.assetId || job.error) seen[job.id] = notificationState(job);
    localStorage.setItem(seenKey, JSON.stringify(seen));
  }
  const unseen = job => seen[job.id] !== notificationState(job);
  $('generation-indicators').innerHTML = `${generating || jobs.some(j=>['queued','running','submitting'].includes(j.status) || pitchCheckPending(j)) ? '<i class="generation-spinner" title="Generating or checking pitch"></i>' : ''}${jobs.some(j=>j.assetId && unseen(j)) ? '<i class="review-dot success" title="New takes"></i>' : ''}${jobs.some(j=>j.error && unseen(j)) ? '<i class="review-dot failure" title="Generation errors"></i>' : ''}`;
  const nextSelected = selectedTakeId(jobs,selectedJob);
  if (nextSelected !== selectedJob) reviewUI.flush();
  selectedJob = nextSelected;
  generationLayoutObserver.disconnect();
  if (prompts.length) {
    const headings = ['Version','Take','Status','Settings','Generated'].map(label=>`<span class="prompt-column-label">${label}</span>`).join('');
    const cards = sortPromptGenerationSections(prompts).map(p=>{
      const promptKey = `${project.id}:prompt:${p.id}`;
      const selectedSection = [p.current,...p.previous].some(j=>j.id===selectedJob), panelId = `prompt-takes-${p.current.id}`;
      return `<section class="generation-status-group prompt-take-section open ${selectedSection ? 'section-selected' : ''}"><div class="generation-status-heading">${headings}</div><div id="${panelId}" class="generation-status-items" data-status-items="${escape(promptKey)}">${[p.current,...p.previous].map(job=>`<section class="generation-prompt-group" role="listitem">${renderGenerationRow(job)}</section>`).join('')}<button class="prompt-history-link" data-open-prompt-history="${escape(p.id)}">Take history · ${p.previous.length+1} total</button></div></section>`;
    }).join('');
    $('jobs').innerHTML = `<section class="project-generations-dashboard" aria-label="Project generations"><div class="generation-batch-list by-prompt" role="list" aria-label="Prompt generations">${cards}</div></section>`;
    const list = $('jobs').querySelector('.generation-batch-list');
    generationLayoutObserver.observe(list); fitGenerationGroups();
    if (previousProject === scope) {
      $('jobs').querySelectorAll('[data-status-items]').forEach(e=>e.scrollTop=previousGroupScroll.get(e.dataset.statusItems)||0);
      list.scrollTop=previousListScroll;
    }
  } else $('jobs').innerHTML = '<p class="hint">No generations for this prompt yet.</p>';
  renderGenerationViewer(jobs.find(j=>j.id===selectedJob));
  $('open-take-history').disabled = !selectedJob;
}

function renderTakeActions(j) {
  $('selected-take-seed').textContent = recordedSeed(j); $('selected-take-seed').hidden = !j;
  if (!j) { $('selected-take-actions').innerHTML = ''; $('selected-take-favorite').innerHTML = ''; $('selected-take-secondary-actions').innerHTML = ''; return; }
  const current = attemptCost(j,project), next = quote(j.draft,project);
  $('selected-take-seed').textContent += ' · '+current.source+(current.value==null?'':' '+usd(current.value));
  const rerunPrice = next.estimate==null ? ' · unpriced' : ' · ≈'+usd(next.estimate);
  const finalPrice = quote({...j.draft,resolution:'1080p',draftMode:false},project);
  const finalExists = project.jobs.some(final => final.sourceDraftJobId === j.id && !['failed', 'cancelled', 'expired'].includes(final.status));
  $('selected-take-favorite').innerHTML = `<button data-favorite="${j.id}" aria-label="${j.favorite ? 'Unfavorite' : 'Favorite'} take" aria-pressed="${Boolean(j.favorite)}" data-hint="${j.favorite ? 'Remove from favorites' : 'Favorite this take'}">${j.favorite ? '★' : '☆'}</button>`;
  const canRerun = canRetryTake(j), rerunHint = canRerun ? 'Rerun with the recorded seed, original prompt, settings and references. Older takes without a recorded seed receive a new recorded seed.' : j.retryJobId ? 'This take already has a rerun. Select its latest attempt to rerun again.' : 'Rerun is available after this request finishes.';
  const seedSupported = j.draft.provider !== 'higgsfield' && config.providers.find(p => p.id === (j.provider || j.draft.provider))?.models.find(m => m.id === j.draft.model)?.supportsSeed !== false;
  $('selected-take-actions').innerHTML = `<button data-history="${j.id}" data-hint="Load this take’s recorded text, variables, references and settings into Prompt Composer. Your current draft is preserved.">Load prompt</button><button data-retry="${j.id}" data-hint="${rerunHint}" ${!canRerun || retryingJobs.has(j.id) ? 'disabled' : ''}>${retryingJobs.has(j.id) ? 'Rerunning…' : '↻ Rerun this take'+rerunPrice}</button>${seedSupported && !j.sourceDraftJobId ? `<button data-retry-new-seed="${j.id}" data-hint="Rerun the same prompt and references with a different recorded seed." ${!canRerun || retryingJobs.has(j.id) ? 'disabled' : ''}>New seed${rerunPrice}</button>` : ''}`;
  $('selected-take-secondary-actions').innerHTML = `${j.draft.draftMode && j.status === 'succeeded' && !finalExists && Date.now() < Date.parse(j.createdAt) + 7 * 86400000 ? `<button data-finalize="${j.id}" ${generating ? 'disabled' : ''}>Render 1080p final ${finalPrice.estimate==null?'· unpriced':'· ≈'+usd(finalPrice.estimate)}</button>` : ''}${j.providerId && !j.assetId && !['failed', 'cancelled', 'expired'].includes(j.status) ? `<button data-refresh="${j.id}">Refresh status</button>` : ''}`;
}

async function useTakeInNewPrompt(job) {
  const owner = project;
  await persistDraft(); reviewUI.flush();
  const draft = draftFromTake(job);
  const prompt = await api(projectUrl('/prompts', owner.id), 'POST', { name: `${draft.title || 'Untitled'} — iteration`.slice(0, 160) });
  if (project?.id !== owner.id) return;
  project.prompts.push(prompt);
  draft.title = prompt.name;
  const record = newDraftRecord(draft, prompt.id);
  // Keep the copied draft authoritative over the new prompt's empty saved state.
  record.baseline = fingerprint(blankDraft(prompt.name, prompt.id)); record.dirty = true;
  activateDraft(record); revealReferenceDock();
  toast('New prompt created with the take’s pinned references and independent text.');
}
function playGeneration() {
  if (workspaceMode !== 'generations' || takeDetailsTab !== 'video') return;
  const video = $('generation-video').querySelector('video');
  if (!video) return;
  if (video.ended) video.currentTime = 0;
  // Browsers may require a user gesture for sound; controls remain available.
  video.play().catch(() => {});
}
function renderGenerationViewer(job) {
  const downloadAsset = project?.assets.find(a => a.id === job?.assetId);
  $('generation-reference-count').textContent = job ? `(${job.draft.assetAliases?.length || job.draft.references?.length || 0})` : '';
  $('generation-download-actions').hidden = !downloadAsset;
  if (downloadAsset) { $('download-generation').href = assetUrl(downloadAsset) + '?download'; $('download-generation').download = downloadAsset.name; }
  else { $('download-generation').removeAttribute('href'); $('download-generation').removeAttribute('download'); }
  const key = [project?.id, job?.id, job?.assetId, job?.status].join(':');
  if (key !== generationViewerKey) {
    generationViewerKey = key;
    const asset = project?.assets.find(a => a.id === job?.assetId);
    $('generation-video').innerHTML = asset ? `<video controls playsinline preload="metadata" src="${assetUrl(asset)}" aria-label="Selected generation"></video>` : `<p class="hint">${job ? escape(generationErrorMessage(job) ? 'No video available. See the error details on the right.' : 'This take is ' + job.status.replaceAll('_', ' ') + '.') : 'Select a take to preview it here.'}</p>`;
    const video = $('generation-video').querySelector('video');
    const ownerId = project?.id;
    if (video) video.onplay = safe(async () => {
      if (job.watchedAt || workspaceMode !== 'generations' || project?.id !== ownerId) return;
      watchedThisVisit.add(job.id);
      const id = project.id;
      const saved = await api(projectUrl('/jobs/' + job.id, id), 'PATCH', { watched: true });
      job.watchedAt = saved.watchedAt; renderDraftList();
      if (project?.id === id) { Object.assign(project.jobs.find(j => j.id === job.id), saved); renderJobs(); }
    });
  }
  $('selected-take-title').textContent = job ? `${generationRevisions.get(job.id)?.takeLabel || 'Take ' + promptTakeSummary(job, project.jobs).number} · ${job.draft.title || 'Untitled'}` : 'Select a take';
  renderTakeActions(job);
  reviewUI.render(job);
  $('executed-prompt-label').title = job && !generationPrompt(job.draft).exact ? 'Reconstructed from the recorded prompt snapshot' : 'Full text sent to the provider';
  $('generation-reference-tray').innerHTML = (job?.draft.assetAliases?.length ? job.draft.assetAliases : (job?.draft.references || []).map((id, i) => ({ id: 'image' + (i + 1), assetId: id, source: 'local' }))).map(alias => {
    const source = bindingSource(alias), url = sourcePreview(source);
    const type = alias.mediaType || project.assets.find(a => a.id === alias.assetId)?.mime.split('/')[0] || 'image';
    return `<figure><button class="snapshot-reference" data-inspect-snapshot="${job.id}" aria-label="Inspect recorded reference @${escape(alias.id)}">${!alias.assetId ? '<span class="media-icon">◇</span>' : /video/i.test(type) ? `<video preload="metadata" muted src="${escape(url)}#t=0.1"></video>` : /audio/i.test(type) ? '<span class="media-icon">♫</span>' : `<img loading="lazy" src="${escape(url)}" alt="">`}</button><figcaption>@${escape(alias.id)}<small>${alias.elementVersion ? `Version ${escape(alias.elementVersion)}` : 'Recorded input'}</small></figcaption></figure>`;
  }).join('') || '<p class="hint">No references attached to this take.</p>';
  $('generation-prompt-text').textContent = job ? generationPrompt(job.draft).text : 'Select a take to see its prompt.';
  const variables = job?.draft.variables || [];
  $('generation-variable-count').textContent = job ? `(${variables.length})` : '';
  $('generation-variable-values').innerHTML = variables.length
    ? `<dl>${variables.map(variable => `<div><dt>{${escape(variable.name)}}</dt><dd>${escape(variable.value || variable.defaultValue || '')}</dd></div>`).join('')}</dl>`
    : `<p class="hint">${job ? 'No variables recorded for this take.' : 'Select a take to see its recorded variables.'}</p>`;
  renderReferenceDock();
  showTakeDetailsTab(takeDetailsTab);
}
let flushTakeNotes = () => {};
let takeNotesQueue = Promise.resolve();
function editTakeNotes(job) {
  flushTakeNotes();
  const owner = project, dialog = $('take-notes-dialog'), input = $('take-notes-text'), status = $('take-notes-status');
  let timer, revision = 0, pending = false;
  $('take-notes-name').textContent = job.draft.title || 'Untitled take';
  input.value = job.notes || ''; status.textContent = 'Changes save automatically.';
  const save = () => {
    clearTimeout(timer);
    if (!pending) return;
    pending = false;
    const notes = input.value, version = revision;
    takeNotesQueue = takeNotesQueue.then(async () => {
      try {
        await api(projectUrl('/jobs/' + job.id, owner.id), 'PATCH', { notes });
        if (version === revision && dialog.open) status.textContent = 'Saved';
      } catch (error) {
        if (version === revision) { pending = true; status.textContent = 'Not saved: ' + error.message; }
        toast('Generation notes were not saved: ' + error.message, true);
      }
    });
  };
  flushTakeNotes = save;
  input.oninput = () => {
    revision++; pending = true; job.notes = input.value;
    if (project?.id === owner.id) { const current = project.jobs.find(j => j.id === job.id); if (current) current.notes = input.value; }
    status.textContent = 'Saving…'; clearTimeout(timer); timer = setTimeout(save, 400);
  };
  dialog.onclose = () => { save(); if (project?.id === owner.id) renderJobs(); };
  dialog.showModal(); input.focus();
}
function inspectGeneration(job) {
  const prompt = generationPrompt(job.draft);
  $('take-details-title').textContent = job.draft.title || 'Untitled take';
  $('take-details-info').textContent = `${job.provider || job.draft.provider || 'BytePlus'} · ${job.draft.model} · ${job.draft.duration}s · ${job.draft.resolution}`;
  $('take-details-note').textContent = prompt.exact ? 'Read-only snapshot of the full text sent to the provider.' : 'Historical prompt snapshot. This older take did not store the exact provider text.';
  $('take-details-prompt').textContent = prompt.text || 'No text recorded for this take.';
  const aliases = job.draft.assetAliases?.length ? job.draft.assetAliases : (job.draft.references || []).map((id, i) => ({ id: 'image' + (i + 1), assetId: id, source: 'local' }));
  $('take-details-assets').innerHTML = aliases.map(alias => {
    const source = bindingSource(alias), url = escape(sourcePreview(source));
    const type = alias.mediaType || project.assets.find(a => a.id === alias.assetId)?.mime || 'image';
    const media = /video/i.test(type) ? `<video controls playsinline preload="metadata" src="${url}"></video>` : /audio/i.test(type) ? `<audio controls preload="metadata" src="${url}"></audio>` : `<img src="${url}" alt="${escape(alias.id)}">`;
    return `<figure>${media}<figcaption><strong>@${escape(alias.id)}</strong><span>${escape(source.name)}</span>${alias.elementId ? `<small>Element version ${escape(alias.elementVersion || alias.elementVersionId)}</small>` : ''}</figcaption></figure>`;
  }).join('') || '<p class="hint">No assets attached to this take.</p>';
  $('take-details-dialog').showModal();
}
function renderAll() { renderSidebar(); renderAssets(); renderPreview(); renderJobs(); renderGenerate(); renderDraftList(); renderReferences(); renderElementLibrary(); }
let refreshStops;
async function selectProject(id) {
  if (project) await persistDraft();
  const nextProject = await api(projectUrl('', id)); nextProject.draft = notebookDraft(nextProject.draft); elementEditorOpen = false; $('element-editor').hidden = true; selectedLibraryElements = []; selectedHumanAsset = null; libraryAssets = []; humanError = ''; humanLoading = false; project = nextProject; project.prompts ||= []; selected = null; activeTag = ''; folder = 'elements'; $('search').value = '';
  generationSounds.baseline(id, project.jobs || [], project);
  draftBook = JSON.parse(draftStorage.getItem(bookKey(id)) || '[]');
  const foreignPromptIds = new Set(projects.filter(p => p.id !== id).flatMap(p => (p.prompts || []).map(prompt => prompt.id)));
  const isolated = draftBook.filter(d => !foreignPromptIds.has(d.promptId));
  if (isolated.length !== draftBook.length) draftStorage.setItem(bookKey(id) + ':recovered-before-isolation', JSON.stringify(draftBook));
  draftBook = isolated;
  const firstPrompt = project.prompts.find(isActivePrompt);
  draftBook = draftBook.filter(d => !project.prompts.some(p => p.id === d.promptId && p.deletedAt));
  const snapshot = firstPrompt ? preferredPromptSnapshot(firstPrompt, project.jobs) : {};
  const activeRecords = restorableDraftRecords(draftBook, project.prompts);
  if (project.restoredFrom && !activeRecords.length) activeRecords.push(...draftBook.filter(r=>!r.promptId));
  activeDraft = activeRecords.find(d => d.id === draftStorage.getItem(bookKey(id) + ':active')) || activeRecords.at(-1) || newDraftRecord(snapshot.draft || blankDraft(firstPrompt?.name || 'Untitled prompt', firstPrompt?.id || null), firstPrompt?.id || null, Boolean(snapshot.history));
  if (!activeDraft.dirty && !hasPromptContent(activeDraft.draft) && activeDraft.promptId) activeDraft = hasPromptContent(project.prompts.find(p => p.id === activeDraft.promptId)?.draft) ? activeDraft : recoverOtherWindowDraft(activeDraft.promptId) || activeDraft;
  await refreshElementLibrary();
  refreshStops(id);
  localStorage.setItem('damage-project', id); activateDraft(activeDraft, lastPromptWorkspace); renderAll(); void loadHumanTray();
}
function openProjectDialog() { $('project-dialog-title').textContent = 'New project'; $('new-project-name').value = ''; $('project-dialog').showModal(); $('new-project-name').focus(); }
async function refreshProject(id = project?.id, { background = false } = {}) {
  if (!id || (background && liveUpdatesPaused)) return;
  const fresh = await api(projectUrl('', id)); fresh.prompts ||= [];
  if (background && liveUpdatesPaused) return;
  projects = projects.map(p => p.id === id ? fresh : p);
  if (project?.id === id) { generationSounds.observe(id, fresh.jobs || [], fresh); const draft = project.draft; project = fresh; project.draft = draft; renderSidebar(); renderAssets(); renderJobs(); renderReferences(); variableUI.render(); }
}
function downloadJSON(value, name) { const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' })); const a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
async function importFiles(files) {
  if (!files?.length) return;
  if (!project) return toast('Create a project before importing assets.', true);
  const id = project.id; let imported = 0; const importedIds = [];
  $('import-assets').disabled = true;
  try {
    for (const file of files) {
      if (file.size > 100 * 1024 * 1024) { toast(`${file.name} is over the 100 MB limit.`, true); continue; }
      const response = await fetch(projectUrl(`/assets?name=${encodeURIComponent(file.name)}`, id), { method: 'POST', headers: { 'Content-Type': file.type === 'audio/x-wav' ? 'audio/wav' : file.type }, body: file });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      imported++; importedIds.push(result.id); if (project?.id === id) selected = result.id;
    }
    toast(`${imported} asset${imported === 1 ? '' : 's'} imported to the asset library.`);
  } finally { if (project?.id === id) { folder = 'all'; tab = 'assets'; activeTag = ''; $('search').value = ''; } await refreshProject(id); renderPreview(); renderGenerate(); $('file-input').value = ''; $('import-assets').disabled = false; }
  return importedIds;
}
async function addReference(id) { dropTrayAsset(null, id); }
function insertSectionMention(box, id) {
  const input = box.querySelector('textarea'), end = input.selectionStart, start = input.value.slice(0, end).lastIndexOf('@');
  input.setRangeText('@' + id + ' ', start, end, 'end');
  project.draft.sections[box.dataset.section].text = input.value;
  box.querySelector('.section-mentions').hidden = true; fitSectionText(input); input.focus(); updateDraft(); scheduleOwnedSection(project.draft.sections[box.dataset.section]);
}
function updateMentions(input, menu) {
  const match = /(?:^|[^a-z0-9_@])@([a-z0-9_-]*)$/.exec(input.value.slice(0, input.selectionStart));
  menu.hidden = !match;
  menu.innerHTML = match ? project.draft.assetAliases.filter(a => a.id.startsWith(match[1])).map(a => `<button data-section-mention="${escape(a.id)}">@${escape(a.id)}</button>`).join('') || '<p class="hint">Attach an asset on the right to use its @ID.</p>' : '';
}
async function refreshJob(id, projectId = project.id, options = {}) { await api(projectUrl(`/jobs/${id}/refresh`, projectId), 'POST', {}); await refreshProject(projectId, options); }

function applyConnectionState(nextConfig) {
  const changed = config && config.connected !== nextConfig.connected;
  config = nextConfig;
  $('connection-label').textContent = config.connected ? 'Configured' : 'Setup';
  document.querySelector('.connection-dot').classList.toggle('connected', config.connected);
  $('connection-description').textContent = config.connected ? 'Damage has a configured video service. Add or manage service connections here as the studio expands.' : 'Projects, imports and prompting work now. Configure a video service when you are ready to generate.';
  $('connection-list').innerHTML = config.providers.map(provider => `<div class="setting-row"><span>${escape(provider.name)}</span><strong>${provider.connected ? 'Configured' : 'Setup required'}</strong></div>`).join('');
  const providerIds = config.providers.map(provider => provider.id).join(',');
  const optionIds = [...$('provider').options].map(option => option.value).join(',');
  if (providerIds !== optionIds) {
    const selectedProvider = project?.draft.provider || $('provider').value || config.providers[0]?.id;
    $('provider').innerHTML = config.providers.map(provider => `<option value="${provider.id}">${provider.name}</option>`).join('');
    if (config.providers.some(provider => provider.id === selectedProvider)) $('provider').value = selectedProvider;
    renderModels(project?.draft.model); renderDurations(project?.draft.duration);
  }
  renderGenerate();
  if (changed) toast(config.connected ? 'Video service configured.' : 'No video service is configured.', !config.connected);
}
async function refreshConnection({ background = false } = {}) {
  if (background && liveUpdatesPaused) return;
  try { const next = await api('/api/config'); if (!background || !liveUpdatesPaused) applyConnectionState(next); }
  catch (error) {
    $('connection-label').textContent = 'Unavailable';
    $('provider-state').textContent = 'Damage cannot reach its local server. Reload after restarting it.';
  }
}

function fitSectionText(input) {
  const style = getComputedStyle(input);
  const minimum = input.rows * parseFloat(style.lineHeight) + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) + 2;
  const scroll = input.scrollTop;
  input.style.height = '0px';
  const height = Math.min(135, Math.max(minimum, input.scrollHeight + 2));
  input.style.height = height + 'px';
  input.style.overflowY = input.scrollHeight > input.clientHeight ? 'auto' : 'hidden';
  input.scrollTop = scroll;
}
let ownedSaveTimer, ownedSavePromise = null;
const pendingOwnedSections = new Set();
const ownedSyncErrors = new Map();
function scheduleOwnedSection(section) {
  const owner = sectionOwner(section);
  if (!owner || owner.elementLinked === false || section.elementLinked === false) return;
  ownedSyncErrors.delete(owner.bindingId);
  owner.elementSyncPending = true;
  pendingOwnedSections.add(owner.bindingId);
  storeWindowDraft();
  updateOwnedSyncStatuses();
  clearTimeout(ownedSaveTimer);
  ownedSaveTimer = setTimeout(() => flushOwnedSections().catch(error => { toast('Element sync paused: ' + error.message, true); updateOwnedSyncStatuses(); }), 600);
}
async function ownedConflict(alias) {
  const dialog = $('owned-conflict-dialog');
  $('owned-conflict-description').textContent = `@${alias.id} and its source element have different edits. Choose which content to keep. Your previous generations remain unchanged.`;
  dialog.returnValue = 'cancel';
  const choice = new Promise(resolve => dialog.addEventListener('close', () => resolve(dialog.returnValue), { once: true }));
  dialog.showModal(); return choice;
}
async function flushOwnedSections() {
  clearTimeout(ownedSaveTimer);
  if (ownedSavePromise) { await ownedSavePromise; if (!pendingOwnedSections.size) return; }
  if (!project || !pendingOwnedSections.size) return;
  ownedSavePromise = (async () => {
    while (pendingOwnedSections.size) {
      const bindingId = pendingOwnedSections.values().next().value;
      const alias = project.draft.assetAliases.find(a => a.bindingId === bindingId && a.elementLinked !== false);
      if (!alias) { pendingOwnedSections.delete(bindingId); continue; }
      const owner = project.id, draftId = activeDraft.id;
      const element = await api('/api/element-library/' + alias.elementId);
      if (project.id !== owner || activeDraft.id !== draftId) throw new Error('The active prompt changed before syncing.');
      const base = alias.elementConfigId || (await api(`/api/element-library/${alias.elementId}?version=${alias.elementVersionId}`)).configId;
      const recovered = ownedElementPatch(project.draft, alias, element);
      if (base !== element.configId && (recovered.snippet === undefined || recovered.snippet === element.snippet) && JSON.stringify(recovered.sections) === JSON.stringify(element.sections)) {
        // An interrupted response may have already committed this exact edit.
        project.draft = syncOwnedElement(project.draft, element, bindingId); pendingOwnedSections.delete(bindingId);
        renderSections(); updateDraft(); renderReferences(); continue;
      }
      if (base !== element.configId) {
        const choice = await ownedConflict(alias);
        if (choice === 'unlink') { project.draft = unlinkOwnedElement(project.draft, bindingId); pendingOwnedSections.delete(bindingId); renderSections(); updateDraft(); continue; }
        if (choice === 'element') { project.draft = syncOwnedElement(project.draft, element, bindingId); pendingOwnedSections.delete(bindingId); renderSections(); updateDraft(); renderReferences(); continue; }
        throw new Error('Resolve the linked element conflict or unlink its sections before continuing.');
      }
      const patch = ownedElementPatch(project.draft, alias, element);
      pendingOwnedSections.delete(bindingId);
      try {
        const saved = await api('/api/element-library/' + alias.elementId, 'PATCH', patch);
        if (project.id !== owner || activeDraft.id !== draftId) throw new Error('The active prompt changed before syncing.');
        const live = project.draft.assetAliases.find(a => a.bindingId === bindingId);
        if (live) Object.assign(live, { elementConfigId: saved.configId, elementReferenceId: saved.referenceId, elementVersionId: saved.versionId, elementVersion: saved.version, elementSyncPending: pendingOwnedSections.has(bindingId), injectedSnippet: project.draft.sections.find(s => s.elementBindingId === bindingId && s.elementSectionKind === 'reference')?.text || '' });
        reusableElements = reusableElements.map(e => e.id === saved.id ? saved : e);
        for (const other of project.draft.assetAliases.filter(a => a.elementId === saved.id && a.bindingId !== bindingId && a.elementLinked !== false && !pendingOwnedSections.has(a.bindingId))) if (other.elementConfigId === base) project.draft = syncOwnedElement(project.draft, saved, other.bindingId);
        // Keep the editor's working baseline aligned when its own fields are clean.
        if (editorElement?.id === saved.id && elementEditRevision === elementSavedRevision) { editorVersions = await api(`/api/element-library/${saved.id}/versions`); fillElementEditor(saved); }
        for (const section of project.draft.sections) {
          const box = [...document.querySelectorAll('[data-section-id]')].find(b => b.dataset.sectionId === section.id);
          if (!box) continue;
          const text = box.querySelector('[data-section-text]'), title = box.querySelector('[data-section-title]');
          if (text.value !== section.text) { text.value = section.text; fitSectionText(text); }
          if (title.value !== section.title) title.value = section.title;
        }
        renderReferenceHighlights(); storeWindowDraft(); renderDraftList(); renderElementLibrary();
        ownedSyncErrors.delete(bindingId);
        updateOwnedSyncStatuses();
      } catch (error) { pendingOwnedSections.add(bindingId); if (error.status === 409) continue; throw error; }
    }
  })();
  try { await ownedSavePromise; } catch (error) {
    for (const binding of pendingOwnedSections) ownedSyncErrors.set(binding, error.message);
    updateOwnedSyncStatuses(); throw error;
  } finally { ownedSavePromise = null; }
}
async function applyElementToActivePrompt(element, previousConfigId) {
  if (!project) return;
  const aliases = project.draft.assetAliases.filter(a => a.elementId === element.id && a.elementLinked !== false);
  for (const alias of aliases) {
    let base = alias.elementConfigId;
    if (!base) base = (await api(`/api/element-library/${alias.elementId}?version=${alias.elementVersionId}`)).configId;
    if (base !== previousConfigId || pendingOwnedSections.has(alias.bindingId)) {
      const choice = await ownedConflict(alias);
      if (choice === 'unlink') { project.draft = unlinkOwnedElement(project.draft, alias.bindingId); pendingOwnedSections.delete(alias.bindingId); continue; }
      if (choice !== 'element') { pendingOwnedSections.add(alias.bindingId); alias.elementSyncPending = true; ownedSyncErrors.set(alias.bindingId, 'Resolve the linked element conflict to continue.'); toast('Element saved. Prompt sync is paused until the conflict is resolved.', true); continue; }
    }
    project.draft = syncOwnedElement(project.draft, element, alias.bindingId); pendingOwnedSections.delete(alias.bindingId);
  }
  if (aliases.length) { renderSections(); updateDraft(); renderReferences(); }
}
function ownedSyncState(bindings) {
  const error = bindings.filter(id => pendingOwnedSections.has(id) || project.draft.assetAliases.find(a => a.bindingId === id)?.elementSyncPending).map(id => ownedSyncErrors.get(id)).find(Boolean);
  if (error) return { state: 'error', hint: `Sync paused: ${error} Your edits are kept locally; resolve the issue to sync with the element.` };
  const pending = bindings.some(id => pendingOwnedSections.has(id) || project.draft.assetAliases.find(a => a.bindingId === id)?.elementSyncPending);
  return pending ? { state: 'saving', hint: 'Saving changes to the linked element…' } : { state: 'synced', hint: 'Synced: prompt content matches the linked element.' };
}
function updateOwnedSyncStatuses() {
  document.querySelectorAll('.owned-sync-status[data-linked="true"]').forEach(status => {
    const { state, hint } = ownedSyncState(status.dataset.syncBindings.split(','));
    status.dataset.syncState = state; status.dataset.hint = hint; status.setAttribute('aria-label', hint);
  });
}
let sectionDrag = null;
function setupSectionDrag() {
  const clearDrag = () => document.querySelectorAll('.section-dragging').forEach(s => s.classList.remove('section-dragging'));
  $('prompt-sections').addEventListener('pointerdown', e => {
    if (e.button !== 0 || e.target.closest('input,textarea,button,a,.section-mentions,.section-divider-insert') || !project || !activeDraft) return;
    const row = e.target.closest('[data-section-id], [data-reference-group]'); if (!row) return;
    const ids = row.hasAttribute('data-reference-group') ? project.draft.sections.filter(isReferenceRoleSection).map(s => s.id) : [row.dataset.sectionId];
    if (!ids.length) return;
    sectionDrag = { ids, row, sections: [...project.draft.sections], projectId: project.id, draftId: activeDraft.id, x: e.clientX, y: e.clientY, lastY: e.clientY, moved: false, changed: false };
    e.preventDefault();
  });
  document.addEventListener('pointermove', e => {
    const drag = sectionDrag; if (!drag) return;
    if (project?.id !== drag.projectId || activeDraft?.id !== drag.draftId || !drag.row.isConnected) { sectionDrag = null; clearDrag(); return; }
    if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5) return;
    const direction = Math.sign(e.clientY - drag.lastY); drag.lastY = e.clientY;
    drag.moved = true; e.preventDefault(); drag.row.classList.add('section-dragging');
    const selector = drag.row.classList.contains('reference-role-item') ? '.reference-role-item' : '.prompt-section:not(.reference-role-item), [data-reference-group]';
    const target = document.elementFromPoint(e.clientX, e.clientY)?.closest(selector);
    if (!target || target === drag.row || target.parentNode !== drag.row.parentNode) return;
    const after = e.clientY > target.getBoundingClientRect().top + target.getBoundingClientRect().height / 2;
    // Move only in the pointer's direction so changing row heights cannot bounce it back.
    if (after ? direction <= 0 : direction >= 0) return;
    const refs = drag.sections.filter(isReferenceRoleSection);
    const targetId = target.hasAttribute('data-reference-group') ? refs.at(after ? -1 : 0)?.id : target.dataset.sectionId;
    if (!targetId || drag.ids.includes(targetId)) return;
    const next = reorderPromptSections(drag.sections, drag.ids, targetId, after);
    if (next.every((s, i) => s.id === drag.sections[i].id)) return;
    drag.sections = next; drag.changed = true;
    target.parentNode.insertBefore(drag.row, after ? target.nextSibling : target);
  });
  document.addEventListener('pointerup', () => {
    const drag = sectionDrag; sectionDrag = null; clearDrag();
    if (!drag?.changed || project?.id !== drag.projectId || activeDraft?.id !== drag.draftId) return;
    if (drag.sections.every((s, i) => s.id === project.draft.sections[i]?.id)) { renderSections(); return; }
    project.draft.sections = drag.sections;
    renderSections(); updateDraft();
    for (const id of drag.ids) scheduleOwnedSection(project.draft.sections.find(s => s.id === id));
  });
  document.addEventListener('pointercancel', () => {
    const drag = sectionDrag; sectionDrag = null; clearDrag();
    if (drag?.changed && project?.id === drag.projectId && activeDraft?.id === drag.draftId) renderSections();
  });
}
const foldedSections = new Set();
function sectionOwner(section) { if (!section?.elementBindingId) return null; return project?.draft.assetAliases.find(a => a.bindingId === section.elementBindingId); }
const foldedReferenceGroups = new Set();
const foldIcon = folded => `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="${folded ? 'M9 5l7 7-7 7' : 'M5 9l7 7 7-7'}"/></svg>`;
function renderSections() {
  const sections = project?.draft.sections || [], refs = sections.filter(isReferenceRoleSection);
  const syncStatus = (bindings, linked) => {
    if (!linked) return '';
    const { state, hint } = ownedSyncState(bindings);
    return `<span class="owned-sync-status" data-linked="true" data-sync-bindings="${escape(bindings.join(','))}" data-sync-state="${state}" data-hint="${escape(hint)}" role="img" tabindex="0" aria-label="${escape(hint)}"></span>`;
  };
  let foundReferenceGroup = false;
  const visibleIds = sections.flatMap(s => {
    if (!isReferenceRoleSection(s)) return [s.id];
    if (foundReferenceGroup) return []; foundReferenceGroup = true; return [s.id];
  });
  const dividerInsert = id => id === visibleIds.at(-1) ? '' : `<div class="section-divider-insert"><button data-insert-after="${escape(id)}" aria-label="Insert section">+ Insert section</button></div>`;
  const renderItem = (s, i) => {
    const owner = sectionOwner(s), sourceId = owner?.elementReferenceId || reusableElements.find(e => e.id === owner?.elementId)?.referenceId;
    const reference = isReferenceRoleSection(s), folded = !reference && foldedSections.has(s.id), linked = owner && owner.elementLinked !== false && s.elementLinked !== false;
    const body = `<div class="section-content" ${folded ? 'hidden' : ''}><div class="reference-editor reference-body ${reference || owner ? 'inline-owned-text' : ''}"><div class="reference-highlight" aria-hidden="true"></div><textarea data-section-text rows="${reference ? 1 : 2}" maxlength="${reference ? 5000 : 10000}" aria-label="Text for section ${i + 1}" placeholder="${reference ? 'Add a reference role…' : 'Write your prompt. Type @ for a prompt asset…'}">${escape(s.text)}</textarea></div><div class="section-mentions" hidden></div></div>`;
    if (reference) return `<section class="prompt-section reference-role-item" data-section="${i}" data-section-id="${escape(s.id)}"><input data-section-title hidden value="${escape(s.title)}"><div class="reference-snippet-row">${body}</div></section>`;
    const details = owner ? `<div class="section-owner"><button data-toggle-section-link data-hint="${escape(linkedContentHint(linked))}" aria-description="${escape(linkedContentHint(linked))}" class="section-link-toggle ${linked ? 'linked' : ''}" aria-pressed="${Boolean(linked)}" aria-label="${linked ? 'Unlink' : 'Link'} section ${i + 1} owned by @${escape(owner.id)}">${linked ? 'Linked' : 'Unlinked'}</button><span class="section-owner-name" title="@${escape(owner.id)}"><strong>@${escape(owner.id)}</strong></span>${sourceId && sourceId !== owner.id ? `<span class="source-id" title="AKA @${escape(sourceId)}">AKA @${escape(sourceId)}</span>` : ''}${syncStatus([owner.bindingId], linked)}</div>` : '';
    return `<section class="prompt-section ${folded ? 'folded' : ''}" data-section="${i}" data-section-id="${escape(s.id)}"><div class="panel-heading" title="Drag background to reorder"><button class="section-fold" data-fold-section aria-expanded="${!folded}" aria-label="${folded ? 'Expand' : 'Collapse'} section ${i + 1}">${foldIcon(folded)}</button><span class="cell-number">${i + 1}</span><div class="reference-editor reference-heading"><div class="reference-highlight" aria-hidden="true"></div><input data-section-title value="${escape(s.title)}" maxlength="80" placeholder="Optional heading" aria-label="Heading for section ${i + 1}"></div>${details}${selectionActions()}<div class="section-header-actions"><button data-move-section="-1" ${i === 0 ? 'disabled' : ''} aria-label="Move section ${i + 1} up" data-hint="Move this section up.">↑</button><button data-move-section="1" ${i === sections.length - 1 ? 'disabled' : ''} aria-label="Move section ${i + 1} down" data-hint="Move this section down.">↓</button><button data-remove-section aria-label="Delete section ${i + 1}" data-hint="Remove this section from the prompt. For linked content, you can also choose to remove it from the element.">×</button></div></div>${body}${dividerInsert(s.id)}</section>`;
  };
  const folded = foldedReferenceGroups.has(activeDraft?.id);
  const ownedRefs = refs.filter(s => sectionOwner(s));
  const linkedRefs = ownedRefs.filter(s => sectionOwner(s).elementLinked !== false && s.elementLinked !== false);
  const refsLinked = ownedRefs.length > 0 && linkedRefs.length === ownedRefs.length;
  const group = `<div class="reference-roles-group" data-reference-group><div class="reference-group-heading" title="Drag background to reorder"><button class="section-fold" data-fold-reference-group aria-expanded="${!folded}" aria-label="${folded ? 'Expand' : 'Collapse'} Reference Roles">${foldIcon(folded)}</button><h3>REFERENCE ROLES</h3><button class="reference-add" data-add-reference-role aria-label="Add reference role" title="Add reference role">+</button><div class="section-owner reference-group-details"><button data-toggle-reference-links data-hint="${escape(ownedRefs.length ? linkedContentHint(refsLinked) : 'Reference roles can be linked when they belong to reusable elements.')}" aria-description="${escape(ownedRefs.length ? linkedContentHint(refsLinked) : 'Reference roles can be linked when they belong to reusable elements.')}" class="section-link-toggle ${refsLinked ? 'linked' : ''}" aria-pressed="${refsLinked}" aria-label="${refsLinked ? 'Unlink' : 'Link'} Reference Roles" ${ownedRefs.length ? '' : 'disabled'}>${refsLinked ? 'Linked' : 'Unlinked'}</button>${syncStatus(linkedRefs.map(s => s.elementBindingId), linkedRefs.length > 0)}</div>${selectionActions()}<span class="reference-item-count">${refs.length}</span></div><div class="reference-group-items" ${folded ? 'hidden' : ''}>${refs.map(s => renderItem(s, sections.indexOf(s))).join('') || '<p class="hint">Add reference items using +.</p>'}</div>${refs.length ? dividerInsert(refs[0].id) : ''}</div>`;
  let grouped = false;
  $('prompt-sections').innerHTML = (refs.length ? '' : group) + sections.map((s, i) => { if (!isReferenceRoleSection(s)) return renderItem(s, i); if (grouped) return ''; grouped = true; return group; }).join('');
  document.querySelectorAll('[data-section-text]').forEach(fitSectionText);
  referenceResizeObserver?.disconnect();
  referenceResizeObserver = new ResizeObserver(renderReferenceHighlights);
  document.querySelectorAll('.reference-editor input, .reference-editor textarea').forEach(input => referenceResizeObserver.observe(input));
  renderReferenceHighlights();
}

function showWorkspace(mode) {
  if (workspaceMode === 'generations' && mode !== 'generations') watchedThisVisit.clear();
  if (workspaceMode === 'generations' && mode !== 'generations') reviewUI.flush();
  if (mode === 'composer' || mode === 'generations') { lastPromptWorkspace = mode; localStorage.setItem('damage-prompt-workspace', mode); }
  workspaceMode = mode; document.body.dataset.workspace = mode;
  if (mode === 'generations') renderJobs();
  else $('generation-video').querySelector('video')?.pause();
  for (const type of ['composer', 'assets', 'generations']) {
    $(type === 'composer' ? 'prompt-composer' : type === 'assets' ? 'asset-management' : type === 'elements' ? 'element-management' : 'generation-management').hidden = mode !== type;
    const button = $('manage-' + type);
    button.classList.toggle('active', type === mode);
    button.setAttribute('aria-selected', String(type === mode));
    button.tabIndex = type === mode ? 0 : -1;
  }
  if (mode === 'composer') { document.querySelectorAll('[data-section-text]').forEach(fitSectionText); renderReferenceHighlights(); }
  renderSidebar(); renderReferenceDock();
}
let elementEditorOpen = false, selectedLibraryElements = [], librarySelectionAnchor = null, lastLibraryDrag = 0;
let reusableElements = [], editorElement = null, editorVersions = [], editorSections = [], editorSource;
// A working version keeps its version ID across swaps; its media ID changes.
const libraryPreview = e => e.asset ? `/api/element-library/${e.id}/asset?version=${e.versionId}&asset=${e.asset.id}` : '';
function renderElementLibrary() {
  $('hide-library-element').disabled = !selectedLibraryElements.length;
  $('hide-library-element').textContent = selectedLibraryElements.length && selectedLibraryElements.every(id => reusableElements.find(e => e.id === id)?.hidden) ? 'Unhide' : 'Hide';
  $('element-selection-summary').textContent = `${selectedLibraryElements.length} selected`;
  const query = $('search').value.toLowerCase(), showHidden = $('show-hidden-elements').checked;
  const elements = reusableElements.filter(e => (showHidden || !e.hidden) && `${e.name} ${e.referenceId}`.toLowerCase().includes(query));
  $('element-library-grid').innerHTML = elements.map(e => `<article class="asset-card reusable-element ${e.hidden ? 'hidden-element' : ''} ${selectedLibraryElements.includes(e.id) ? 'selected' : ''}" draggable="true" data-library-element="${e.id}" aria-selected="${selectedLibraryElements.includes(e.id)}" tabindex="0" aria-label="Select element ${escape(e.name)}"><div class="asset-thumb">${!e.asset ? '<span class="media-icon">▱</span>' : e.asset.mime.startsWith('image/') ? `<img loading="lazy" decoding="async" src="${libraryPreview(e)}" alt="${escape(e.name)}" draggable="false">` : e.asset.mime.startsWith('video/') ? '<span class="media-icon" aria-label="Video">▶</span>' : '<span class="media-icon">♫</span>'}${e.asset?.source?.type === 'human' ? realHumanBadge() : ''}<span class="badge">v${e.version}${e.dirty ? ' · DRAFT' : ''}${e.hidden ? ' · HIDDEN' : ''}</span></div><div class="asset-card-body"><strong>${escape(e.name)}</strong>${inPromptBadge(e.id, 'element')}<p>@${escape(e.referenceId)}</p>${e.backup?.state === 'pending' ? '<p class="hint">Backup pending</p>' : ''}</div></article>`).join('') || '<div class="library-empty"><p class="library-info">No matching elements.</p><p class="library-instructions">Create an element to reuse its asset and prompt content.</p></div>';
}
async function selectLibraryElement(id, event = {}) {
  if (event.shiftKey && librarySelectionAnchor) {
    const visible = [...$('element-library-grid').querySelectorAll('[data-library-element]')].map(e => e.dataset.libraryElement);
    const from = visible.indexOf(librarySelectionAnchor), to = visible.indexOf(id);
    if (from >= 0 && to >= 0) selectedLibraryElements = [...new Set([...selectedLibraryElements, ...visible.slice(Math.min(from, to), Math.max(from, to) + 1)])];
  } else if (event.metaKey || event.ctrlKey) {
    selectedLibraryElements = selectedLibraryElements.includes(id) ? selectedLibraryElements.filter(value => value !== id) : [...selectedLibraryElements, id];
    librarySelectionAnchor = id;
  } else { selectedLibraryElements = [id]; librarySelectionAnchor = id; }
  renderElementLibrary();
  const first = selectedLibraryElements[0];
  if (first && (editorElement?.id !== first || !elementEditorOpen)) await openElementEditor(first);
  else if (!first) await closeElementEditor();
}
let promptElementsProcessing = false, pendingPromptElements = null;
async function processPromptElements(ids, targetId, action) {
  if (promptElementsProcessing) throw new Error('Elements are still being added. Wait for the spinner to finish.');
  promptElementsProcessing = true;
  pendingPromptElements = { ids, targetId, projectId: project?.id, draftId: activeDraft?.id };
  renderReferences();
  const count = ids.length;
  $('prompt-elements-progress').hidden = false;
  $('prompt-elements-progress-text').textContent = count === 1 ? 'Adding element…' : `Adding ${count} elements…`;
  $('prompt-asset-panel').setAttribute('aria-busy', 'true');
  try { return await action(); }
  finally {
    promptElementsProcessing = false;
    pendingPromptElements = null;
    renderReferences();
    $('prompt-elements-progress').hidden = true;
    $('prompt-asset-panel').setAttribute('aria-busy', 'false');
  }
}
async function useLibraryElements(ids, targetId) {
  ids = [...new Set(ids)];
  if (!targetId && ids.length > 1) ids = ids.filter(id => !project.draft.assetAliases.some(a => a.elementId === id));
  if (!ids.length) return toast('These elements are already in the prompt.');
  if (ids.length === 1) return useLibraryElement(ids[0], targetId);
  return processPromptElements(ids, null, () => attachLibraryElements(ids));
}
async function attachLibraryElements(ids) {
  await flushOwnedSections(); await flushElementSave();
  const owner = project.id, draftId = activeDraft.id;
  const elements = await Promise.all(ids.map(id => api('/api/element-library/' + id)));
  // Validate the entire group before changing the draft or freezing any versions.
  let next = project.draft;
  for (const element of elements) next = attachLibraryElement(next, element);
  const frozen = [];
  for (const element of elements) frozen.push(await api(`/api/element-library/${element.id}/use`, 'POST', { versionId: element.versionId, configId: element.configId }));
  if (project?.id !== owner || activeDraft?.id !== draftId) throw new Error('The active prompt changed. Drop the group again.');
  next = project.draft;
  for (const element of frozen) next = attachLibraryElement(next, element);
  project.draft = next; selectedElement = next.assetAliases.at(-1).id;
  renderSections(); updateDraft(); renderReferences();
  await refreshElementLibrary();
  if (editorElement && frozen.some(e => e.id === editorElement.id)) { const first = frozen.find(e => e.id === editorElement.id); editorVersions = await api(`/api/element-library/${first.id}/versions`); fillElementEditor(first); }
  toast(`${frozen.length} elements added to the prompt.`);
}
const elementLibraryUrl = () => '/api/element-library?projectId=' + encodeURIComponent(project?.id || '');
async function refreshElementLibrary() { const id = project?.id; const items = id ? await api(elementLibraryUrl()) : []; if (project?.id !== id) return; reusableElements = items; renderAssets(); }
let elementSaveTimer, elementSavePromise = null, elementEditRevision = 0, elementSavedRevision = 0;
function scheduleElementSave() {
  if (!editorElement || $('element-title').disabled) return;
  elementEditRevision++;
  $('element-editor-status').textContent = 'Saving working draft…';
  clearTimeout(elementSaveTimer);
  elementSaveTimer = setTimeout(() => flushElementSave().catch(error => { $('element-editor-status').textContent = 'Not saved: ' + error.message; }), 500);
}
async function flushElementSave() {
  clearTimeout(elementSaveTimer);
  if (elementSavePromise) await elementSavePromise;
  if (elementSavedRevision === elementEditRevision || !editorElement) return;
  const revision = elementEditRevision, id = editorElement.id, source = editorSource, promptOwner = project?.id, promptDraft = activeDraft?.id;
  const value = { projectId: editorElement.projectId || project.id, baseVersionId: editorElement.versionId, baseConfigId: editorElement.configId, name: $('element-title').value, referenceId: $('element-default-id').value.trim().replace(/^@/, ''), snippet: $('element-snippet').value, sections: structuredClone(editorSections), hidden: $('element-hidden').checked, ...(source !== undefined ? { source } : {}) };
  elementSavePromise = (async () => {
    const saved = await api('/api/element-library/' + id, 'PATCH', value);
    const previousConfigId = editorElement.configId;
    editorElement = saved; elementSavedRevision = revision;
    if (project?.id === promptOwner && activeDraft?.id === promptDraft) await applyElementToActivePrompt(saved, previousConfigId);
    if (editorSource === source) editorSource = undefined;
    reusableElements = await api(elementLibraryUrl());
    editorVersions = await api(`/api/element-library/${id}/versions`);
    renderElementLibrary();
    if (revision === elementEditRevision) {
      // Reflect ID remapping without interrupting active text edits.
      if ($('element-snippet').value !== saved.snippet) $('element-snippet').value = saved.snippet;
      if (JSON.stringify(editorSections.map(s => [s.title, s.text])) !== JSON.stringify(saved.sections.map(s => [s.title, s.text]))) { editorSections = structuredClone(saved.sections); renderEditorSections(); } else editorSections = structuredClone(saved.sections);
      $('element-version-choice').innerHTML = editorVersions.map((v, i) => `<option value="${v.versionId}">v${v.version} · ${i === 0 ? v.dirty ? 'Working draft' : 'Used' : 'Archived'}</option>`).join('');
      $('element-stable-id').textContent = `Element UUID: ${saved.id}\nConfig UUID: ${saved.configId}\nVersion UUID: ${saved.versionId}\nAsset UUID: ${saved.asset?.id || 'No asset'}`;
      $('element-editor-status').textContent = saved.backup.state === 'synced' ? 'Working draft autosaved and backed up. Archived when used in a prompt.' : saved.backup.state === 'off' ? 'Saved locally. Element backups are off.' : 'Working draft autosaved locally. Backup pending.';
    }
  })();
  try { await elementSavePromise; } finally { elementSavePromise = null; }
  if (elementSavedRevision !== elementEditRevision) await flushElementSave();
}
async function useLibraryElement(id, targetId, versionId) {
  const existing = project?.draft.assetAliases.find(a => a.elementId === id && a.id !== targetId);
  if (existing) { selectedElement = existing.id; updateElementSelection(); return toast(`This element is already attached as @${existing.id}.`); }
  return processPromptElements([id], targetId, () => attachSingleLibraryElement(id, targetId, versionId));
}
async function attachSingleLibraryElement(id, targetId, versionId) {
  if (!project) throw new Error('Choose a project first.');
  await flushElementSave();
  await flushOwnedSections();
  const projectId = project.id, draftId = activeDraft.id;
  let e = await api(`/api/element-library/${id}${versionId ? '?version=' + versionId : ''}`);
  let updatePrompts = true;
  if (targetId) {
    $('replace-element-description').textContent = `Replace @${targetId} with ${e.name}? Its prompt ID stays @${targetId}. Imported prompt references will use that ID.`;
    const dialog = $('replace-element-dialog');
    const choice = await new Promise(resolve => {
      dialog.onclose = () => resolve(dialog.returnValue);
      dialog.returnValue = 'cancel';
      dialog.showModal();
    });
    if (choice !== 'asset' && choice !== 'prompts') return;
    updatePrompts = choice === 'prompts';
  }
  if (project?.id !== projectId || activeDraft?.id !== draftId) throw new Error('The active prompt changed. Drop the element again.');
  attachLibraryElement(project.draft, e, targetId, { updatePrompts }); // Validate limits before freezing the working version.
  e = await api(`/api/element-library/${id}/use`, 'POST', { versionId: e.versionId, configId: e.configId });
  if (project?.id !== projectId || activeDraft?.id !== draftId) throw new Error('The active prompt changed. Drop the element again.');
  project.draft = attachLibraryElement(project.draft, e, targetId, { updatePrompts });
  if (editorElement?.id === e.id && editorElement.versionId === e.versionId) { editorVersions = await api(`/api/element-library/${e.id}/versions`); fillElementEditor(e); }
  await refreshElementLibrary();
  selectedElement = targetId || project.draft.assetAliases.at(-1).id;
  renderSections(); updateDraft(); renderReferences();
  toast(`${e.name} v${e.version} attached as @${selectedElement}.`);
}
function renderEditorSections() {
  $('element-editor-sections').innerHTML = editorSections.map((s, i) => `<div class="element-template-section" data-template-section="${i}"><div class="row"><input data-template-title aria-label="Element section ${i + 1} heading" maxlength="80" placeholder="Optional heading" value="${escape(s.title)}"><button type="button" data-template-remove="${i}" class="quiet" aria-label="Remove element section ${i + 1}">×</button></div><textarea data-template-text aria-label="Element section ${i + 1} text" maxlength="10000" rows="3">${escape(s.text)}</textarea></div>`).join('');
}
function renderEditorAssets() {
  $('element-asset-choice').innerHTML = '<option value="">Keep current asset</option>' + importedAssets(project).map(a => `<option value="local:${a.id}">${escape(a.name)}</option>`).join('') + libraryAssets.map(a => `<option value="human:${escape(a.id)}">Real Human · ${escape(a.name)}</option>`).join('');
  const url = editorSource === null ? '' : editorSource ? sourcePreview(editorSource) : libraryPreview(editorElement || {});
  const mime = editorSource?.mediaType === 'Video' ? 'video/mp4' : editorSource?.mediaType === 'Audio' ? 'audio/mpeg' : editorSource ? 'image/png' : editorElement?.asset?.mime;
  $('element-editor-asset').innerHTML = !url ? '<span>Drop an asset here, import a file, or select one below</span>' : mime?.startsWith('image/') ? `<img src="${escape(url)}" alt="Element asset">` : mime?.startsWith('video/') ? `<video src="${escape(url)}" controls playsinline></video>` : `<audio src="${escape(url)}" controls></audio>`;
  if (url && (editorSource ? editorSource.type === 'human' : editorSource !== null && editorElement?.asset?.source?.type === 'human')) $('element-editor-asset').insertAdjacentHTML('beforeend', realHumanBadge());
}
function fillElementEditor(element) {
  elementEditRevision = elementSavedRevision = 0;
  editorElement = element; editorSource = undefined; editorSections = structuredClone(element?.sections || []);
  const archived = Boolean(element && editorVersions[0]?.versionId !== element.versionId);
  $('element-editor-heading').textContent = archived ? 'Archived element version' : 'Selected element';
  $('element-title').value = element?.name || ''; $('element-default-id').value = element?.referenceId || ''; $('element-snippet').value = element?.snippet || ''; $('element-hidden').checked = Boolean(element?.hidden);
  $('element-stable-id').textContent = element ? `Element UUID: ${element.id}\nConfig UUID: ${element.configId}\nVersion UUID: ${element.versionId}\nAsset UUID: ${element.asset?.id || 'No asset'}` : 'Stable element, config, version and asset IDs are created when saved.';
  $('element-version-choice').innerHTML = editorVersions.length ? editorVersions.map((v, i) => `<option value="${v.versionId}" ${v.versionId === element?.versionId ? 'selected' : ''}>v${v.version} · ${new Date(v.updatedAt).toLocaleString()}${i === 0 ? v.dirty ? ' · Working draft' : ' · Used' : ' · Archived'}</option>`).join('') : '<option>New element</option>';
  const backup = reusableElements.find(e => e.id === element?.id)?.backup;
  $('element-backup-status').textContent = element ? backup?.state === 'synced' ? `${backup.provider || 'Dropbox'} backup synced · ${backup.path}` : backup?.state==='off' ? 'Saved locally. Element backups are off.' : `Local copy saved · Backup pending${backup?.error ? ': ' + backup.error : ''}` : 'Saved locally first. Configure automatic backups in Storage.';
  renderEditorSections(); renderEditorAssets();
  for (const id of ['element-title', 'element-default-id', 'element-snippet', 'element-hidden', 'element-add-section', 'element-asset-choice', 'element-upload', 'element-load-humans', 'element-clear-asset', 'element-save']) $(id).disabled = archived;
  $('element-editor-sections').querySelectorAll('input,textarea,button').forEach(input => input.disabled = archived);
  $('element-save').hidden = archived;
  $('element-copy').disabled = !element; $('element-use').disabled = !element || !project; $('element-retry-backup').disabled = !element; $('element-version-choice').disabled = !element;
  $('element-editor-status').textContent = archived ? 'Archived versions are immutable. Copy this version to create a new element.' : element?.dirty ? 'Working draft autosaved. Archived when used in a prompt.' : 'Used version preserved. New edits autosave into a working draft.';
}
async function openElementEditor(id, versionId) {
  await flushOwnedSections();
  await flushElementSave();
  editorVersions = id ? await api(`/api/element-library/${id}/versions`) : [];
  fillElementEditor(id ? editorVersions.find(v => v.versionId === versionId) || editorVersions[0] : null);
  if (selectedLibraryElements[0] !== id) { selectedLibraryElements = id ? [id] : []; librarySelectionAnchor = id; }
  elementEditorOpen = true; $('element-editor').hidden = false; showWorkspace('assets'); renderPreview(); renderElementLibrary();
}
function showElementDetailTab(name) {
  for (const button of document.querySelectorAll('[data-element-tab]')) {
    const active = button.dataset.elementTab === name;
    button.setAttribute('aria-selected', String(active)); button.tabIndex = active ? 0 : -1;
    $('element-' + button.dataset.elementTab + '-panel').hidden = !active;
  }
  if (name !== 'asset') $('element-editor-asset').querySelectorAll('video,audio').forEach(media => media.pause());
}
function restoreInlineElementEditor() {
  $('element-editor').append($('element-editor-form'));
  $('element-editor-close').setAttribute('aria-label', 'Deselect element');
}
function openElementDetails() {
  const dialog = $('element-details-dialog');
  if (dialog.open) return;
  dialog.insertBefore($('element-editor-form'), dialog.firstElementChild);
  $('element-editor-close').setAttribute('aria-label', 'Close element details');
  showElementDetailTab('asset'); dialog.showModal();
}
async function closeElementDetails() {
  await flushElementSave();
  $('element-editor-asset').querySelectorAll('video,audio').forEach(media => media.pause());
  $('element-details-dialog').close();
}
function showElementCategory() { folder = 'elements'; tab = 'assets'; $('search').value = ''; showWorkspace('assets'); renderAssets(); }
async function closeElementEditor() { await flushElementSave(); selectedLibraryElements = []; librarySelectionAnchor = null; elementEditorOpen = false; $('element-editor').hidden = true; renderPreview(); renderElementLibrary(); }
function setEditorSource(assetId, humanId) {
  if (!elementEditorOpen || $('element-save').hidden) throw new Error('Choose a current element version to replace its asset.');
  const asset = humanId ? libraryAssets.find(a => a.id === humanId) : project?.assets.find(a => a.id === assetId);
  if (!asset) throw new Error('Asset is no longer available.');
  editorSource = { type: humanId ? 'human' : 'local', assetId: asset.id, ...(humanId ? {} : { projectId: project.id }), mediaType: humanId ? asset.type : asset.mime.startsWith('video/') ? 'Video' : asset.mime.startsWith('audio/') ? 'Audio' : 'Image' };
  renderEditorAssets(); scheduleElementSave();
}
function setupElementLibrary() {
  let lastElementClick = null;
  document.querySelector('.element-detail-tabs').onclick = event => {
    const button = event.target.closest('[data-element-tab]'); if (button) showElementDetailTab(button.dataset.elementTab);
  };
  document.querySelector('.element-detail-tabs').onkeydown = event => {
    const tabs = [...document.querySelectorAll('[data-element-tab]')], index = tabs.indexOf(event.target);
    if (index < 0 || !['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    showElementDetailTab(tabs[next].dataset.elementTab); tabs[next].focus();
  };
  $('element-details-dialog').addEventListener('close', restoreInlineElementEditor);
  $('element-details-dialog').addEventListener('cancel', event => { event.preventDefault(); closeElementDetails().catch(error=>toast(error.message,true)); });
  $('element-library-grid').ondblclick = safe(async event => {
    const tile = event.target.closest('[data-library-element]'); if (event.target.closest('button') || $('element-details-dialog').open) return;
    const id = tile?.dataset.libraryElement || (lastElementClick && Date.now() - lastElementClick.time < 500 ? lastElementClick.id : null);
    if (!id) return;
    await openElementEditor(id); openElementDetails();
  });
 $('show-hidden-elements').onchange = renderAssets;
  for (const id of ['filter-local', 'filter-human', 'filter-images', 'filter-video', 'filter-audio', 'show-hidden-assets']) $(id).onchange = renderAssets;
  $('hide-library-element').onclick = safe(async () => {
    await flushElementSave();
    const ids = [...selectedLibraryElements];
    const hidden = !ids.every(id => reusableElements.find(e => e.id === id)?.hidden);
    for (const id of ids) {
      const element = await api('/api/element-library/' + id);
      const saved = await api('/api/element-library/' + id, 'PATCH', { ...element, hidden, baseVersionId: element.versionId, baseConfigId: element.configId });
      if (editorElement?.id === id) fillElementEditor(saved);
    }
    await refreshElementLibrary();
  });
  $('hide-asset').onclick = safe(async () => {
    const asset = previewAsset(); if (!asset) return;
    if (asset.human) {
      const ids = new Set(project.hiddenHumanAssets || []);
      ids.has(asset.id) ? ids.delete(asset.id) : ids.add(asset.id);
      project.hiddenHumanAssets = [...ids];
      await api(projectUrl(), 'PATCH', { hiddenHumanAssets: project.hiddenHumanAssets });
    } else {
      const saved = await api(projectUrl('/assets/' + asset.id), 'PATCH', { hidden: !asset.hidden });
      Object.assign(asset, saved);
    }
    renderAssets();
  });

  $('browse-elements').onclick = showElementCategory;
  $('new-library-element').onclick = safe(async () => {
    $('new-library-element').disabled = true;
    try { let n = 1; while (reusableElements.some(e => e.referenceId === 'element' + n)) n++;
      const created = await api('/api/element-library', 'POST', { projectId: project.id, name: 'Element ' + n, referenceId: 'element' + n, snippet: '', sections: [] });
      await refreshElementLibrary(); showElementCategory(); await openElementEditor(created.id);
    } finally { $('new-library-element').disabled = false; }
  });
  $('element-library-grid').onclick = safe(async e => {
    const card = e.target.closest('[data-library-element]');
    if (card && Date.now() - lastLibraryDrag > 300) {
      const id = card.dataset.libraryElement, now = Date.now();
      const double = !e.shiftKey && !e.metaKey && !e.ctrlKey && (e.detail >= 2 || (lastElementClick?.id === id && now - lastElementClick.time < 400));
      lastElementClick = {id,time:now};
      await selectLibraryElement(id, e);
      if (double && !$('element-details-dialog').open) { await openElementEditor(id); openElementDetails(); }
    }
  });
  $('element-library-grid').ondragstart = e => { const card = e.target.closest('[data-library-element]'); if (card) { const ids = selectedLibraryElements.includes(card.dataset.libraryElement) ? selectedLibraryElements : [card.dataset.libraryElement]; e.dataTransfer.setData('application/x-damage-elements', JSON.stringify(ids)); e.dataTransfer.setData('application/x-damage-element', card.dataset.libraryElement); } };
  $('element-library-grid').onkeydown = safe(async e => { const card = e.target.closest('[data-library-element]'); if (card && !e.target.closest('button') && ['Enter', ' '].includes(e.key)) { e.preventDefault(); await selectLibraryElement(card.dataset.libraryElement, e); } });
  $('element-editor-form').addEventListener('input', e => { if (e.target.matches('#element-title, #element-default-id, #element-snippet, [data-template-title], [data-template-text]')) scheduleElementSave(); });
  $('element-hidden').addEventListener('change', scheduleElementSave);
  $('element-editor-sections').oninput = e => { const row = e.target.closest('[data-template-section]'); if (row) editorSections[row.dataset.templateSection][e.target.matches('[data-template-title]') ? 'title' : 'text'] = e.target.value; };
  $('element-editor-sections').onclick = e => { const remove = e.target.closest('[data-template-remove]'); if (remove) { editorSections.splice(Number(remove.dataset.templateRemove), 1); renderEditorSections(); scheduleElementSave(); } };
  $('element-add-section').onclick = () => { if (editorSections.length >= 19) return toast('Use up to 19 element sections.', true); editorSections.push({ id: crypto.randomUUID(), title: '', text: '' }); renderEditorSections(); scheduleElementSave(); };
  $('element-title').oninput = () => { if (!editorElement) $('element-default-id').value = elementIdFromFilename($('element-title').value, []); };
  $('element-asset-choice').onchange = () => {
    const [type, id] = $('element-asset-choice').value.split(':'); if (!id) { editorSource = undefined; return renderEditorAssets(); }
    const a = type === 'human' ? libraryAssets.find(a => a.id === id) : project.assets.find(a => a.id === id);
    editorSource = { type, assetId: id, ...(type === 'local' ? { projectId: project.id } : {}), mediaType: type === 'human' ? a.type : a.mime.startsWith('video/') ? 'Video' : a.mime.startsWith('audio/') ? 'Audio' : 'Image' }; renderEditorAssets(); scheduleElementSave();
  };
  $('element-load-humans').onclick = safe(async () => { await loadHumanTray(); renderEditorAssets(); });
  $('element-clear-asset').onclick = () => { editorSource = null; renderEditorAssets(); scheduleElementSave(); };
  async function uploadEditorAsset(file) {
    if (!project) throw new Error('Choose a project to import this asset.');
    const response = await fetch(projectUrl('/assets') + '?name=' + encodeURIComponent(file.name), { method: 'POST', headers: { 'Content-Type': file.type }, body: file });
    const asset = await response.json(); if (!response.ok) throw new Error(asset.error);
    await refreshProject(); editorSource = { type: 'local', projectId: project.id, assetId: asset.id, mediaType: asset.mime.startsWith('video/') ? 'Video' : asset.mime.startsWith('audio/') ? 'Audio' : 'Image' }; renderEditorAssets(); scheduleElementSave();
  }
  $('element-upload').onclick = () => $('element-upload-input').click();
  $('element-upload-input').onchange = safe(async e => { if (e.target.files[0]) await uploadEditorAsset(e.target.files[0]); e.target.value = ''; });
  $('element-editor-asset').ondragover = e => { if (!$('element-save').hidden) { e.preventDefault(); $('element-editor-asset').classList.add('dragging'); } };
  $('element-editor-asset').ondragleave = () => $('element-editor-asset').classList.remove('dragging');
  $('element-editor-asset').ondrop = safe(async e => { e.preventDefault(); e.stopPropagation(); $('element-editor-asset').classList.remove('dragging'); if ($('element-save').hidden) return; const assetId = e.dataTransfer.getData('application/x-damage-asset'), humanId = e.dataTransfer.getData('application/x-damage-human'); if (assetId || humanId) return setEditorSource(assetId, humanId); if (e.dataTransfer.files.length !== 1) throw new Error('Drop one asset onto the element.'); await uploadEditorAsset(e.dataTransfer.files[0]); });
  $('element-editor-form').onsubmit = safe(async e => { e.preventDefault(); await flushElementSave(); });
  $('element-version-choice').onchange = safe(async () => { const versionId = $('element-version-choice').value; await flushElementSave(); fillElementEditor(editorVersions.find(v => v.versionId === versionId)); });
  $('element-copy').onclick = safe(async () => { $('element-copy').disabled = true; try { await flushElementSave(); const copy = await api(`/api/element-library/${editorElement.id}/copy`, 'POST', { versionId: editorElement.versionId }); await refreshElementLibrary(); await openElementEditor(copy.id); } finally { $('element-copy').disabled = false; } });
  $('element-retry-backup').onclick = safe(async () => { $('element-retry-backup').disabled = true; try { await flushElementSave(); await api(`/api/element-library/${editorElement.id}/backup`, 'POST', {}); await refreshElementLibrary(); fillElementEditor(editorElement); } finally { $('element-retry-backup').disabled = false; } });
  $('element-use').onclick = safe(async () => { await flushElementSave(); await useLibraryElement(editorElement.id, null, editorElement.versionId); revealReferenceDock(); updateAssetBadges(); });
  $('prompt-assets').ondblclick = safe(async e => {
    if (e.target.closest('input, button, [data-hint]')) return;
    const tile = e.target.closest('[data-alias]');
    const alias = tile && project?.draft.assetAliases[tile.dataset.alias];
    if (alias && alias.source !== 'element') {
      const source=bindingSource(alias);
      return openAssetPreview({name:source.name,mime:({image:'image/png',video:'video/mp4',audio:'audio/wav'})[String(source.mediaType).toLowerCase()]},sourcePreview(source));
    }
    if (!alias) return;
    if (workspaceMode === 'assets' && elementEditorOpen && editorElement?.id === alias.elementId) {
      await flushElementSave(); await flushOwnedSections();
      showWorkspace('composer'); return;
    }
    await flushOwnedSections();
    await openElementEditor(alias.elementId, alias.elementVersionId);
  });
}

function finderTarget(node) {
  const elementTarget = element => element?.asset ? { url: `/api/element-library/${element.id}/reveal?version=${encodeURIComponent(element.versionId)}` } : { reason: 'This element has no media file yet.' };
  const localTarget = (id, owner = project?.id) => ({ url: `/api/projects/${owner}/assets/${id}/reveal` });
  const remote = () => ({ reason: 'This Real Human asset is hosted remotely and has no local file.' });
  const reusable = node.closest('[data-library-element]');
  if (reusable) return elementTarget(reusableElements.find(e => e.id === reusable.dataset.libraryElement));
  if (node.closest('#element-editor-asset')) return elementTarget(editorElement);
  const tile = node.closest('#prompt-assets [data-element-id]');
  if (tile) {
    const alias = project?.draft.assetAliases.find(a => a.id === tile.dataset.elementId);
    if (!alias?.assetId) return { reason: 'Assign an asset to this reference first.' };
    if (alias.source === 'element') return { url: `/api/element-library/${alias.elementId}/reveal?version=${encodeURIComponent(alias.elementVersionId)}` };
    return alias.source === 'human' ? remote() : localTarget(alias.assetId, alias.sourceProjectId || project.id);
  }
  const asset = node.closest('[data-asset]'); if (asset) return localTarget(asset.dataset.asset);
  if (node.closest('[data-human-asset]')) return remote();
  if (node.closest('#preview-content')) { const a = previewAsset(); return a ? a.human ? remote() : localTarget(a.id) : null; }
  if (node.closest('#generation-video')) { const job = project?.jobs.find(j => j.id === selectedJob); return job?.assetId ? localTarget(job.assetId) : null; }
  return null;
}
async function start() {
  await draftStorage.init();
  setupStorage({
    api, getProject:()=>project,
    async collectBooks(id) {
      reviewUI.flush(); flushTakeNotes(); await takeNotesQueue;
      await persistDraft();
      // Re-read IndexedDB to include saves made by other prompt windows since startup.
      const entries=new Map([...draftStorage.entries(),...await draftBackend.entries()]);
      if (project.id!==id) throw Error('The selected project changed. Reopen Storage.');
      const books=[];
      for (const [key,value] of entries) {
        if (!key.startsWith('damage-drafts:') || !key.endsWith(':'+id)) continue;
        books.push({current:key===bookKey(id),active:entries.get(key+':active'),records:JSON.parse(value)});
      }
      return books;
    },
    async importBooks({id,books}) {
      const main=books.find(b=>b.current) || books[0];
      for (const b of books) {
        const key=b===main ? bookKey(id) : 'damage-drafts:'+crypto.randomUUID()+':'+id;
        draftStorage.setItem(key,JSON.stringify(b.records));
        if (b.active) draftStorage.setItem(key+':active',b.active);
      }
      await draftStorage.flush();
      projects=await api('/api/projects');
      await selectProject(id);
      toast('Restored as a new project. Automatic retries and analysis are paused.');
    }
  });
  setupCosts({api,getProject:()=>project,getConfig:()=>config,readDraft,refresh:refreshProject,renderGenerate});
  const board = setupPitchLeaderboard(() => project, () => activeDraft?.promptId || project?.draft?.promptId);
  refreshStops = setupStops({
    api, getProject: () => project, toast,
    snapshot() {
      const job = workspaceMode === 'generations' && project.jobs.find(j => j.id === selectedJob);
      const ranking = board.snapshot();
      const shown = project.jobs.find(j => j.id === ranking?.take) || job;
      const checklist = $('review-checklist-dialog').open;
      return {
        mode:workspaceMode, promptId:activeDraft?.promptId, prompt:shown?.draft.title || $('shot-title').value,
        jobId:job?.id, seed:shown?.draft.seed, board:ranking, checklist, tab:takeDetailsTab,
        time:$('generation-video').querySelector('video')?.currentTime,
        checklistScroll:$('review-checklist-dialog').querySelector('.dialog-panel-body').scrollTop,
        reviewScroll:$('generation-review-panel').scrollTop, composerScroll:$('prompt-scroll-area').scrollTop,
        evidence: (checklist ? project.reviewCriteria?.map(c => [c.name,c.expected,c.guidance].filter(Boolean).join(' · ')).join('\n') || 'Project defaults' : ranking ? $('leaderboard-project').innerText :
          job ? $('generation-review').innerText : workspaceMode === 'composer' ?
          readDraft().sections.map(s => s.title + '\n' + s.text).join('\n') : $('search').value).slice(0,16000)
      };
    },
    async restore(v) {
      if (v.promptId && !project.prompts.some(p => p.id === v.promptId && isActivePrompt(p)))
        throw Error('This prompt is inactive or missing. Its saved evidence is still in Recording stops.');
      if (v.jobId && !project.jobs.some(j => j.id === v.jobId))
        throw Error('This take is no longer available. See the saved evidence in Recording stops.');
      $('pitch-leaderboard-dialog').close();
      if (v.promptId && activeDraft?.promptId !== v.promptId) await selectPrompt(v.promptId);
      if (v.jobId) {
        if (!currentPromptJobs().some(j => j.id === v.jobId)) throw Error('Take unavailable for this prompt.');
        reviewUI.flush();
        selectedJob = v.jobId;
      }
      showWorkspace(v.mode);
      if (v.mode === 'composer') $('prompt-scroll-area').scrollTop = v.composerScroll;
      if (v.mode === 'assets') { $('search').value = v.evidence; renderAssets(); }
      if (v.mode === 'generations') {
        showTakeDetailsTab(v.tab);
        $('generation-review-panel').scrollTop = v.reviewScroll;
        const video = $('generation-video').querySelector('video');
        if (video && v.time != null) { video.pause(); video.currentTime = v.time; }
      }
      if (v.board && !board.restore(v.board)) {
        $('leaderboard-project').textContent += ' · Saved take or checks unavailable. Showing current results.';
      }
      if (v.checklist) {
        await reviewUI.editChecklist();
        $('review-checklist-dialog').querySelector('.dialog-panel-body').scrollTop = v.checklistScroll;
      }
    }
  });
  setupAssetContextMenu({ resolveTarget: finderTarget, api, toast });
  const refreshAppTools = async () => {
    const owner = project?.id;
    $('refresh-app-tools').disabled = true;
    $('app-tools-project').textContent = project ? 'Configure checks for ' + project.name + '. Settings belong to this project, independently of prompt templates.' : 'Select a project to configure generation checks.';
    $('app-tools-list').textContent = 'Checking available tools…';
    try {
      const [catalog, checklist] = await Promise.all([api('/api/evaluators'), owner ? api(`/api/projects/${owner}/review-checklist`) : Promise.resolve({criteria:[]})]);
      $('app-tools-list').innerHTML = renderToolCatalog(catalog.evaluators, checklist.criteria, Boolean(owner));
    } catch (error) { $('app-tools-list').textContent = 'Could not check tools: ' + error.message; }
    finally { $('refresh-app-tools').disabled = false; }
  };
  let editingToolId = null;
  const showToolKind = () => { $('tool-python-fields').hidden = $('tool-kind').value !== 'python'; $('tool-http-fields').hidden = $('tool-kind').value !== 'http'; };
  const openToolEditor = async id => {
    const tool = id ? await api('/api/tools/' + id) : null; editingToolId = id || null;
    $('tool-editor-form').reset(); $('tool-editor-heading').textContent = tool ? 'Edit tool' : 'Add tool';
    $('tool-name').value = tool?.name || ''; $('tool-description').value = tool?.description || ''; $('tool-kind').value = tool?.kind || 'python';
    $('tool-script').value = tool?.script || ''; $('tool-url').value = tool?.url || ''; $('tool-token').value = '';
    $('tool-default-inputs').value = JSON.stringify(tool?.settings || {},null,2); $('tool-enabled').checked = tool?.enabled !== false;
    $('tool-editor-error').textContent = ''; showToolKind(); $('tool-editor-dialog').showModal();
  };
  $('add-app-tool').onclick = safe(() => openToolEditor()); $('tool-kind').onchange = showToolKind;
  $('tool-file').onchange = safe(async () => { const file = $('tool-file').files[0]; if (!file) return; if (file.size > 128*1024) throw Error('Choose a Python script up to 128 KB.'); $('tool-script').value = await file.text(); });
  $('tool-editor-form').onsubmit = async event => {
    event.preventDefault(); $('save-app-tool').disabled = true; $('tool-editor-error').textContent = '';
    try {
      const input = {name:$('tool-name').value,description:$('tool-description').value,kind:$('tool-kind').value,script:$('tool-script').value,url:$('tool-url').value,settings:JSON.parse($('tool-default-inputs').value),enabled:$('tool-enabled').checked,trusted:$('tool-trusted').checked};
      if ($('tool-token').value || !editingToolId) input.token = $('tool-token').value;
      await api('/api/tools' + (editingToolId ? '/' + editingToolId : ''),editingToolId ? 'PATCH' : 'POST',input);
      $('tool-editor-dialog').close(); await refreshAppTools(); toast('Tool saved. Configure it on a checklist item to run it.');
    } catch(error) { $('tool-editor-error').textContent = error.message; }
    finally { $('save-app-tool').disabled = false; }
  };
  $('open-app-settings').onclick = () => { $('app-settings-dialog').showModal(); void refreshAppTools(); };
  $('refresh-app-tools').onclick = refreshAppTools;
  $('app-tools-list').onclick = safe(async event => {
    const edit = event.target.closest('[data-edit-tool]'); if (edit) { await openToolEditor(edit.dataset.editTool); return; }
    if (!event.target.closest('[data-configure-tool]') || !project) return;
    await reviewUI.editChecklist();
    $('app-settings-dialog').close();
  });
  const updatePauseControl = () => { $('pause-live-updates').checked = liveUpdatesPaused; $('open-app-settings').title = liveUpdatesPaused ? 'App settings · live updates paused' : 'App settings'; };
  updatePauseControl();
  $('pause-live-updates').onchange = e => { liveUpdatesPaused = e.target.checked; localStorage.setItem('damage-pause-live-updates', String(liveUpdatesPaused)); updatePauseControl(); };
  window.addEventListener('storage', e => { if (e.key === 'damage-pause-live-updates') { liveUpdatesPaused = e.newValue === 'true'; updatePauseControl(); } });
  $('generation-sounds').checked = generationSounds.enabled;
  $('preview-generation-sounds').disabled = !generationSounds.enabled;
  $('generation-sounds').onchange = e => { generationSounds.setEnabled(e.target.checked); $('preview-generation-sounds').disabled = !generationSounds.enabled; };
  $('preview-generation-sounds').onclick = () => generationSounds.preview();
  document.addEventListener('pointerdown', () => void generationSounds.arm(), { passive: true });
  document.addEventListener('keydown', () => void generationSounds.arm());
  window.addEventListener('storage', e => { if (e.key === 'damage-generation-sounds') { generationSounds.setEnabled(e.newValue !== 'off'); $('generation-sounds').checked = generationSounds.enabled; $('preview-generation-sounds').disabled = !generationSounds.enabled; } });
  const initialConfig = await api('/api/config'); projects = await api('/api/projects');
  projectPromptUI.setup(); reviewUI.setup(); variableUI.setup();
  setupSelectionUI({ context: () => ({ project, record: activeDraft, elements: reusableElements }), variableUI, api, refreshElements: refreshElementLibrary, flush: persistDraft, toast, apply: (next, changedSectionId) => { project.draft = next; renderSections(); updateDraft(); renderReferences(); if (changedSectionId) scheduleOwnedSection(project.draft.sections.find(s => s.id === changedSectionId)); } });
  setupElementLibrary(); await refreshElementLibrary();
  applyConnectionState(initialConfig);
  const savedId = localStorage.getItem('damage-project') || localStorage.getItem('video-prompting-project');
  const availableProjects = projects.filter(p => !p.hidden);
  if (availableProjects.length) await selectProject(availableProjects.some(p => p.id === savedId) ? savedId : availableProjects[0].id); else renderAll();
  $('show-hidden-projects').onchange = renderSidebar;
  const views = ['composer', 'assets', 'generations'];
  for (const type of views) {
    const button = $('manage-' + type);
    button.onclick = () => showWorkspace(type);
    button.onkeydown = e => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault();
      const index = e.key === 'Home' ? 0 : e.key === 'End' ? views.length - 1 : (views.indexOf(type) + (e.key === 'ArrowRight' ? 1 : -1) + views.length) % views.length;
      showWorkspace(views[index]); $('manage-' + views[index]).focus();
    };
  }
  $('add-element').onclick = safe(() => addEmptyElement());
  $('edit-prompt-element').onclick = safe(async () => { await flushOwnedSections(); const alias = project?.draft.assetAliases.find(a => a.id === selectedElement); if (alias?.source === 'element') await openElementEditor(alias.elementId, alias.elementVersionId); });
  $('delete-element').onclick = () => {
    if (!selectedElement) return;
    try { project.draft = removePromptElement(project.draft, selectedElement); selectedElement = null; updateDraft(); renderReferences(); }
    catch (error) { window.alert(error.message); }
  };
  $('new-prompt').onclick = () => { $('new-prompt-name').value = ''; $('prompt-name-dialog').showModal(); };
  $('prompt-name-form').onsubmit = safe(async e => { e.preventDefault(); await persistDraft(); const prompt = await api(projectUrl('/prompts'), 'POST', { name: $('new-prompt-name').value }); project.prompts.push(prompt); activateDraft(newDraftRecord(blankDraft(prompt.name, prompt.id), prompt.id)); $('prompt-name-dialog').close(); });
  $('manage-project-prompts').onclick = safe(() => projectPromptUI.open());
  $('delete-prompt').onclick = safe(async () => {
      const owner = project?.id, id = activeDraft?.promptId;
      if (!project?.prompts.some(p => p.id === id && !p.deletedAt)) return;
      const prompt = project.prompts.find(p => p.id === id);
      $('delete-prompt-description').textContent = `Delete “${prompt.name}”?${draftBook.some(d => d.promptId === id && d.dirty) ? ' It has edited drafts.' : ''}`;
      const dialog = $('delete-prompt-dialog');
      const result = new Promise(resolve => dialog.addEventListener('close', () => resolve(dialog.returnValue), { once: true }));
      dialog.showModal();
      if (await result !== 'delete' || project.id !== owner) return;
      await persistDraft();
      const deleted = await api(projectUrl('/prompts/' + id), 'DELETE');
      Object.assign(prompt, deleted);
      draftBook = draftBook.filter(d => d.promptId !== id);
      if (activeDraft?.promptId === id) {
        const next = project.prompts.find(isActivePrompt);
        if (next) { activeDraft = null; await selectPrompt(next.id); }
        else {
          activateDraft(newDraftRecord(blankDraft('Untitled prompt', null), null));
        }
      }
      storeWindowDraft(); renderDraftList();
  });
  const promptMenu=$('prompt-context-menu'); let duplicateSource=null;
  const closePromptMenu=()=>{promptMenu.hidden=true;};
  $('draft-list').oncontextmenu=e=>{
    const button=e.target.closest('.draft-button');if(!button)return;
    const record=button.dataset.draft?draftBook.find(d=>d.id===button.dataset.draft):null;
    const id=record?.promptId || button.dataset.prompt;
    if(!id)return;
    e.preventDefault();duplicateSource={projectId:project.id,promptId:id,recordId:record?.id};
    promptMenu.hidden=false;
    promptMenu.style.left=Math.max(6,Math.min(e.clientX,innerWidth-promptMenu.offsetWidth-6))+'px';
    promptMenu.style.top=Math.max(6,Math.min(e.clientY,innerHeight-promptMenu.offsetHeight-6))+'px';
    $('duplicate-prompt').focus();
  };
  document.addEventListener('pointerdown',e=>{if(!promptMenu.contains(e.target))closePromptMenu();},{capture:true});
  document.addEventListener('scroll',closePromptMenu,{capture:true,passive:true});
  window.addEventListener('resize',closePromptMenu);
  document.addEventListener('keydown',e=>{if(!promptMenu.hidden&&['Escape','Tab'].includes(e.key))closePromptMenu();});
  $('duplicate-prompt').onclick=safe(async()=>{
    const source=duplicateSource;closePromptMenu();if(!source||source.projectId!==project?.id)return;
    const original=project.prompts.find(p=>p.id===source.promptId);if(!original)return;
    const record=draftBook.find(d=>d.id===source.recordId);
    const draft=record?.id===activeDraft?.id?readDraft():record?.draft || generationPromptDraft(original);
    const copy=await api(projectUrl('/prompts/'+original.id+'/duplicate'),'POST',{draft});
    if(project?.id!==source.projectId)return;
    project.prompts.push(copy);await selectPrompt(copy.id);toast('Prompt duplicated. Generation history starts empty.');
  });
  $('draft-list').onclick = safe(async e => {
    const b = e.target.closest('[data-draft]');
    if (b) { await persistDraft(); activateDraft(draftBook.find(d => d.id === b.dataset.draft), lastPromptWorkspace); }
    const prompt = e.target.closest('[data-prompt]'); if (prompt) await selectPrompt(prompt.dataset.prompt);
  });
  $('cancel-history').onclick = () => { pendingHistory = null; $('history-dialog').close(); };
  $('open-history').onclick = () => openHistory();
  $('replace-history').onclick = () => openHistory(true);
  $('history-dialog').addEventListener('close', () => { pendingHistory = null; });
  const renamePromptElement = safe(e => {
    if (!e.target.matches('[data-element-name]')) return;
    const alias = project.draft.assetAliases[e.target.closest('[data-alias]').dataset.alias];
    if (alias.id === e.target.value.trim().replace(/^@/, '')) return;
    try { project.draft = renameAlias(project.draft, alias.id, e.target.value.trim().replace(/^@/, '')); selectedElement = e.target.value.trim().replace(/^@/, ''); renderSections(); updateDraft(); }
    finally { renderReferences(); }
  });
  $('prompt-assets').addEventListener('change', renamePromptElement);
  $('prompt-assets').addEventListener('focusout', renamePromptElement);
  $('prompt-assets').onclick = safe(async e => { const tile = e.target.closest('[data-element-id]'); selectedElement = tile?.dataset.elementId || null; updateElementSelection(); });
  $('prompt-assets').onfocusin = e => { const tile = e.target.closest('[data-element-id]'); if (tile) { selectedElement = tile.dataset.elementId; updateElementSelection(); } };
  $('asset-grid').ondragstart = e => { const card = e.target.closest('[data-asset], [data-human-asset]'); if (card?.draggable) e.dataTransfer.setData(card.dataset.humanAsset ? 'application/x-damage-human' : 'application/x-damage-asset', card.dataset.humanAsset || card.dataset.asset); };
  const acceptsElementDrop = e => e.target.closest('#prompt-assets, #element-drop-bucket') && Array.from(e.dataTransfer.types).some(t => ['Files', 'application/x-damage-asset', 'application/x-damage-human', 'application/x-damage-element', 'application/x-damage-elements'].includes(t));
  $('prompt-asset-panel').ondragover = e => { if (acceptsElementDrop(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; (e.target.closest('[data-element-id], #element-drop-bucket') || $('prompt-assets')).classList.add('dragging'); } };
  $('prompt-asset-panel').ondragleave = e => { (e.target.closest('[data-element-id], #element-drop-bucket') || $('prompt-assets')).classList.remove('dragging'); };
  $('prompt-asset-panel').ondrop = safe(async e => {
    if (!acceptsElementDrop(e)) return;
    e.preventDefault(); e.stopPropagation();
    const elementId = e.target.closest('[data-element-id]')?.dataset.elementId, projectId = project.id, draftId = activeDraft.id;
    document.querySelectorAll('#prompt-assets, #element-drop-bucket, [data-element-id], #element-editor-asset').forEach(t => t.classList.remove('dragging'));
    const group = e.dataTransfer.getData('application/x-damage-elements');
    if (group) return useLibraryElements(JSON.parse(group), elementId);
    const reusableId = e.dataTransfer.getData('application/x-damage-element');
    if (reusableId) return useLibraryElement(reusableId, elementId);
    const humanId = e.dataTransfer.getData('application/x-damage-human');
    if (humanId) return dropTrayAsset(elementId, null, humanId);
    let assetId = e.dataTransfer.getData('application/x-damage-asset');
    if (!assetId) {
      const files = Array.from(e.dataTransfer.files);
      if (files.some(f => !/^(image|video|audio)\//.test(f.type)) || (elementId && files.length !== 1)) throw new Error('Drop images, videos, or audio into the tray, or one asset onto a tile.');
      const ids = await importFiles(files);
      if (project.id !== projectId || activeDraft.id !== draftId) return toast('Images imported. Return to the original prompt to assign them.');
      for (const id of ids || []) dropTrayAsset(elementId, id);
      return;
    }
    dropTrayAsset(elementId, assetId);
  });
  let trayDrag = null, trayGhost = null;
  const beginTrayDrag = e => {
    if (e.target.closest('button') && e.target.closest('[data-library-element]')) return;
    const card = e.target.closest('[data-asset], [data-human-asset], [data-library-element]');
    if (e.button !== 0 || !card?.draggable || !project) return;
    trayDrag = { x: e.clientX, y: e.clientY, assetId: card.dataset.asset, humanId: card.dataset.humanAsset, libraryId: card.dataset.libraryElement, libraryIds: card.dataset.libraryElement ? selectedLibraryElements.includes(card.dataset.libraryElement) ? [...selectedLibraryElements] : [card.dataset.libraryElement] : [], name: card.querySelector('strong').textContent, projectId: project.id, draftId: activeDraft.id, moved: false };
    e.preventDefault();
  };
  $('asset-grid').onpointerdown = beginTrayDrag; $('element-library-grid').onpointerdown = beginTrayDrag;
  document.addEventListener('pointermove', e => {
    if (!trayDrag) return;
    if (!trayDrag.moved && Math.hypot(e.clientX - trayDrag.x, e.clientY - trayDrag.y) < 6) return;
    trayDrag.moved = true;
    if (!trayGhost) { trayGhost = document.createElement('div'); trayGhost.className = 'tray-drag-ghost'; trayGhost.textContent = trayDrag.libraryIds.length > 1 ? `${trayDrag.libraryIds.length} elements` : trayDrag.name; document.body.append(trayGhost); }
    trayGhost.style.left = e.clientX + 12 + 'px'; trayGhost.style.top = e.clientY + 12 + 'px';
    const target = document.elementFromPoint(e.clientX, e.clientY);
    const dropTarget = target?.closest('#element-editor-asset') || target?.closest('[data-element-id]') || target?.closest('#prompt-assets, #element-drop-bucket');
    document.querySelectorAll('#prompt-assets, #element-drop-bucket, [data-element-id], #element-editor-asset').forEach(t => t.classList.toggle('dragging', t === dropTarget));
  });
  document.addEventListener('pointerup', safe(async e => {
    const drag = trayDrag; trayDrag = null; trayGhost?.remove(); trayGhost = null;
    document.querySelectorAll('#prompt-assets, #element-drop-bucket, [data-element-id], #element-editor-asset').forEach(t => t.classList.remove('dragging'));
    if (!drag?.moved) return;
    if (drag.libraryId) lastLibraryDrag = Date.now();
    const hit = document.elementFromPoint(e.clientX, e.clientY);
    if (hit?.closest('#element-editor-asset') && project.id === drag.projectId) { if (drag.libraryId) throw new Error('Drop a project or Real Human asset onto the selected element.'); setEditorSource(drag.assetId, drag.humanId); e.preventDefault(); return; }
    const target = hit?.closest('#prompt-assets, #element-drop-bucket');
    if (target && project.id === drag.projectId && activeDraft.id === drag.draftId) { const id = document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-element-id]')?.dataset.elementId; if (drag.libraryId) await useLibraryElements(drag.libraryIds, id); else dropTrayAsset(id, drag.assetId, drag.humanId); }
    e.preventDefault();
  }));
  document.addEventListener('pointercancel', () => { trayDrag = null; trayGhost?.remove(); trayGhost = null; document.querySelectorAll('#prompt-assets, #element-drop-bucket, [data-element-id], #element-editor-asset').forEach(t => t.classList.remove('dragging')); });
  setupSectionDrag();
  function addSection(after = project.draft.sections.length - 1) {
    if (project.draft.sections.length >= 20) return toast('Use up to 20 sections per prompt.', true);
    const section = { id: crypto.randomUUID(), title: '', text: '' };
    project.draft.sections.splice(after + 1, 0, section); renderSections(); updateDraft();
    [...document.querySelectorAll('[data-section-id]')].find(b => b.dataset.sectionId === section.id).querySelector('textarea').focus();
  }
  $('add-section').onclick = () => addSection();
  const selectSectionOwner = row => {
    const section = row && project?.draft.sections?.[Number(row.dataset.section)];
    selectedElement = sectionOwner(section)?.id || null;
    selected = null; selectedHumanAsset = null; updateElementSelection();
  };
  let endingSectionEdit = false;
  document.addEventListener('pointerdown', e => {
    if (e.button !== 0 || workspaceMode !== 'composer' || e.target.closest('.section-selection-actions')) return;
    endingSectionEdit = false;
    if (!e.target.closest('#prompt-sections [data-section], #prompt-sections .reference-group-heading, #prompt-assets [data-element-id], #prompt-asset-panel .element-tray-actions')) {
      selectedElement = null; hoveredReferenceId = null;
      updateElementSelection();
    }
    const active = document.activeElement;
    if (!active?.matches('#prompt-sections [data-section-text], #prompt-sections [data-section-title]') || active === e.target) return;
    // The first click leaves the current editor; a second click enters another one.
    if (e.target.closest('#prompt-sections [data-section-text], #prompt-sections [data-section-title]')) e.preventDefault();
    endingSectionEdit = true;
    active.blur();
    updatePromptReferenceFocus();
  }, true);
  document.addEventListener('selectionchange', updatePromptReferenceFocus);
  document.addEventListener('focusin', e => {
    const input = e.target.closest('#prompt-sections [data-section-text], #prompt-sections [data-section-title]');
    if (input) selectSectionOwner(input.closest('[data-section]'));
    updatePromptReferenceFocus();
  });
  document.addEventListener('focusout', e => {
    if (e.target.matches('#prompt-sections [data-section-text], #prompt-sections [data-section-title]')) {
      selectedElement = null; updateElementSelection();
    }
    requestAnimationFrame(updatePromptReferenceFocus);
  });
  $('prompt-sections').addEventListener('click', e => {
    if (endingSectionEdit) return;
    if (e.target.closest('button,a,.section-mentions,.section-divider-insert')) return;
    const row = e.target.closest('[data-section]');
    if (row) selectSectionOwner(row);
  });
  $('prompt-sections').addEventListener('pointermove', hoverPromptReference);
  $('prompt-sections').addEventListener('pointerleave', () => { referencePointer = { editor: null, x: 0, y: 0 }; hoveredReferenceId = null; if (hintTarget?.matches('.prompt-variable')) hideHint(); updatePromptReferenceFocus(); });
  $('prompt-sections').addEventListener('scroll', e => { if (e.target.matches('[data-section-title], [data-section-text]')) renderReferenceHighlights(); }, true);
  const pastedSectionInputs = new WeakSet();
  $('prompt-sections').addEventListener('focusout', e => {
    if (!e.target.matches('[data-section-text]')) return;
    const row = e.target.closest('[data-section-id]');
    const sectionId = row?.dataset.sectionId, projectId = project?.id, draftId = activeDraft?.id;
    // Let the click that ended editing finish before rebuilding the notebook.
    requestAnimationFrame(() => {
      if (project?.id !== projectId || activeDraft?.id !== draftId) return;
      const section = project.draft.sections.find(s => s.id === sectionId);
      if (!section || !isReferenceRoleSection(section) || section.text?.trim()) return;
      const owner = sectionOwner(section);
      const linked = owner && owner.elementLinked !== false && section.elementLinked !== false;
      project.draft = removeNotebookSection(project.draft, section.id, Boolean(linked));
      renderSections(); updateDraft(); if (linked) scheduleOwnedSection(section);
    });
  });
  $('prompt-sections').onpaste = e => { if (e.target.matches('[data-section-title], [data-section-text]')) pastedSectionInputs.add(e.target); };
  $('prompt-sections').oninput = e => { const box = e.target.closest('[data-section]'); if (!box) return; const section = project.draft.sections[box.dataset.section]; if (e.target.hasAttribute('data-section-title')) section.title = e.target.value; else if (e.target.hasAttribute('data-section-text')) { section.text = e.target.value; updateMentions(e.target, box.querySelector('.section-mentions')); }
    if (pastedSectionInputs.has(e.target) || e.inputType === 'insertFromPaste') {
      pastedSectionInputs.delete(e.target);
      const result = addMissingPasteElements(project.draft, e.target.value);
      const cursor = e.target.selectionStart;
      const normalizedPrefix = addMissingPasteElements(project.draft, e.target.value.slice(0, cursor)).text;
      project.draft = result.draft;
      e.target.value = result.text;
      e.target.setSelectionRange(normalizedPrefix.length, normalizedPrefix.length);
      project.draft.sections[box.dataset.section][e.target.hasAttribute('data-section-title') ? 'title' : 'text'] = result.text;
      if (result.added.length) renderReferences();
      if (result.skipped.length) toast(`Could not create ${result.skipped.map(id => '@' + id).join(', ')}. The prompt already has 50 elements; remove unused elements to make room.`, true);
      else if (result.added.length) toast(`Created ${result.added.length} empty element${result.added.length === 1 ? '' : 's'} from pasted references.`);
      if (e.target.hasAttribute('data-section-text')) updateMentions(e.target, box.querySelector('.section-mentions'));
    }
    if (e.target.hasAttribute('data-section-text')) fitSectionText(e.target);
    updateDraft(); scheduleOwnedSection(project.draft.sections[box.dataset.section]);
  };
  window.addEventListener('resize', () => { document.querySelectorAll('[data-section-text]').forEach(fitSectionText); renderReferenceHighlights(); });
  $('prompt-sections').onkeydown = e => {
    const box = e.target.closest('[data-section]'); if (!box) return;
    const menu = box.querySelector('.section-mentions');
    if (e.key === 'Escape') menu.hidden = true;
    if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && !e.isComposing && e.target.matches('[data-section-text]') && !menu.hidden) {
      updateMentions(e.target, menu);
      const first = menu.querySelector('[data-section-mention]');
      if (!menu.hidden && first) { e.preventDefault(); insertSectionMention(box, first.dataset.sectionMention); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.target.matches('[data-section-text], [data-section-title]')) {
      e.preventDefault(); menu.hidden = true; e.target.blur(); updatePromptReferenceFocus();
    }
  };
  $('prompt-sections').onmousedown = e => { if (e.target.closest('[data-section-mention]')) e.preventDefault(); };
  $('prompt-sections').onclick = safe(async e => {
    const insert = e.target.closest('[data-insert-after]');
    if (insert) {
      const after = project.draft.sections.findIndex(s => s.id === insert.dataset.insertAfter);
      if (after >= 0) addSection(after);
      return;
    }
    if (e.target.closest('[data-fold-reference-group]')) { const id = activeDraft.id; foldedReferenceGroups.has(id) ? foldedReferenceGroups.delete(id) : foldedReferenceGroups.add(id); renderSections(); return; }
    if (e.target.closest('[data-toggle-reference-links]')) {
      const refs = project.draft.sections.filter(s => isReferenceRoleSection(s) && sectionOwner(s));
      const linked = refs.every(s => sectionOwner(s).elementLinked !== false && s.elementLinked !== false);
      const bindings = new Set(refs.map(s => s.elementBindingId));
      project.draft = toggleReferenceRoleLinks(project.draft, !linked);
      for (const binding of bindings) pendingOwnedSections.delete(binding);
      renderSections(); updateDraft();
      for (const binding of bindings) {
        const editable = project.draft.sections.find(s => s.elementBindingId === binding && s.elementLinked !== false);
        if (editable) scheduleOwnedSection(editable);
      }
      return;
    }
    if (e.target.closest('[data-add-reference-role]')) {
      if (project.draft.sections.length >= 20) return toast('Use up to 20 sections per prompt.', true);
      const sections = project.draft.sections, last = sections.findLastIndex(isReferenceRoleSection);
      const item = { id: crypto.randomUUID(), title: 'REFERENCE ROLES', text: '', elementSectionKind: 'reference' };
      sections.splice(last + 1, 0, item); foldedReferenceGroups.delete(activeDraft.id);
      renderSections(); updateDraft(); [...document.querySelectorAll('[data-section-id]')].find(b => b.dataset.sectionId === item.id).querySelector('textarea').focus(); return;
    }
    const box = e.target.closest('[data-section]'); if (!box) return; const i = Number(box.dataset.section), sections = project.draft.sections;
    if (e.target.closest('[data-fold-section]')) { const id = sections[i].id; foldedSections.has(id) ? foldedSections.delete(id) : foldedSections.add(id); renderSections(); return; }
    if (e.target.closest('[data-toggle-section-link]')) {
      const section = sections[i], owner = sectionOwner(section), linked = owner.elementLinked !== false && section.elementLinked !== false;
      project.draft = toggleOwnedSection(project.draft, section.id, !linked); pendingOwnedSections.delete(owner.bindingId);
      const editable = project.draft.sections.find(s => s.elementBindingId === owner.bindingId && s.elementLinked !== false);
      renderSections(); updateDraft(); if (editable) scheduleOwnedSection(editable); return;
    }
    if (e.target.closest('[data-remove-section]')) {
      const removed = sections[i], owner = project.id, draftId = activeDraft.id;
      if (!removed.text?.trim()) {
        project.draft = removeNotebookSection(project.draft, removed.id);
        renderSections(); updateDraft(); return;
      }
      const binding = sectionOwner(removed);
      const linked = binding && binding.elementLinked !== false && removed.elementLinked !== false;
      $('delete-section-description').textContent = `Remove “${removed.title || 'Untitled section'}”?${linked ? ' Choose whether to keep this section in the linked element.' : ''}`;
      $('delete-section-linked').hidden = !linked;
      const dialog = $('delete-section-dialog');
      const result = new Promise(resolve => dialog.addEventListener('close', () => resolve(dialog.returnValue), { once: true }));
      dialog.showModal();
      const choice = await result;
      if (!['prompt', 'linked'].includes(choice) || project.id !== owner || activeDraft.id !== draftId) return;
      const index = project.draft.sections.findIndex(s => s.id === removed.id);
      if (index < 0) return;
      project.draft = removeNotebookSection(project.draft, removed.id, choice === 'linked');
      renderSections(); updateDraft(); if (choice === 'linked') scheduleOwnedSection(removed); return;
    }
    const move = e.target.closest('[data-move-section]'); if (move) { const to = i + Number(move.dataset.moveSection); [sections[i], sections[to]] = [sections[to], sections[i]]; renderSections(); updateDraft(); scheduleOwnedSection(sections[to]); }
    const b = e.target.closest('[data-section-mention]'); if (b) insertSectionMention(box, b.dataset.sectionMention);
  });

  $('new-project').onclick = () => openProjectDialog();
  $('projects').addEventListener('focusout', safe(async e => {
    if (e.target.id !== 'project-name' || !project) return;
    const field = e.target, id = project.id, name = field.value.trim();
    if (name === project.name) { field.value = project.name; return; }
    try {
      const renamed = await api(projectUrl('', id), 'PATCH', { name });
      projects = projects.map(p => p.id === id ? { ...p, name: renamed.name } : p);
      if (project.id === id) { project.name = renamed.name; field.value = renamed.name; renderSidebar(); }
    } catch (error) { if (project.id === id) field.value = project.name; throw error; }
  }));
  $('projects').onkeydown = e => {
    if (e.target.id !== 'project-name') return;
    if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); }
    if (e.key === 'Escape') { e.preventDefault(); e.target.value = project?.name || ''; e.target.blur(); }
  };
  const providerFields = {
    'settings-runway-key': 'RUNWAYML_API_SECRET', 'settings-higgsfield-key': 'HF_API_KEY',
    'settings-api-key': 'ARK_API_KEY', 'settings-access-key': 'BYTEPLUS_ACCESS_KEY',
    'settings-secret-key': 'BYTEPLUS_SECRET_KEY', 'settings-project': 'BYTEPLUS_PROJECT_NAME',
  };
  const dropboxFields = {
    'dropbox-token': 'DROPBOX_ACCESS_TOKEN', 'dropbox-app-key': 'DROPBOX_APP_KEY',
    'dropbox-app-secret': 'DROPBOX_APP_SECRET', 'dropbox-refresh-token': 'DROPBOX_REFRESH_TOKEN',
    'dropbox-folder': 'DROPBOX_FOLDER',
  };
  function setupCredentials(dialog, fields) {
    const inputs = Object.entries(fields).map(([id, key]) => {
      const input = $(id);
      if (input.type !== 'password') return { input, key };
      const clear = document.createElement('input');
      clear.type = 'checkbox';
      clear.id = id + '-clear';
      const label = document.createElement('label');
      label.className = 'clear-credential';
      label.append(clear, ' Clear saved value on save');
      input.closest('label').after(label);
      clear.onchange = () => {
        input.disabled = clear.checked;
        if (clear.checked) input.value = '';
      };
      return { input, key, clear };
    });
    dialog.addEventListener('close', () => {
      for (const { input, clear } of inputs) if (clear) input.value = '';
    });
    async function load() {
      const settings = await api('/api/settings');
      if (!settings.configured) throw new Error('Restart DAMAGE to update Connections.');
      for (const { input, key, clear } of inputs) {
        if (clear) {
          input.value = '';
          input.disabled = clear.checked = false;
          clear.parentElement.hidden = !settings.configured[key];
          input.placeholder = settings.configured[key] ? 'Configured · leave blank to keep' : 'Not configured';
        } else {
          input.value = input.defaultValue = settings[key];
        }
      }
    }
    async function save() {
      const values = {};
      for (const { input, key, clear } of inputs) {
        const value = input.value.trim();
        if (clear?.checked) values[key] = null;
        else if (clear ? value : value !== input.defaultValue) values[key] = value || input.placeholder;
      }
      if (Object.keys(values).length) {
        await api('/api/settings', 'POST', values);
        await load();
      }
    }
    return { load, save };
  }
  const providersForm = setupCredentials($('connection-dialog'), providerFields);
  const dropboxForm = setupCredentials($('dropbox-dialog'), dropboxFields);
  const saveDropbox = dropboxForm.save;
  $('connection').onclick = safe(async () => {
    await providersForm.load();
    $('credentials-status').textContent = '';
    $('connection-dialog').showModal();
  });
  $('configure-dropbox').onclick = safe(async () => {
    await dropboxForm.load();
    $('dropbox-status').textContent = '';
    $('dropbox-dialog').showModal();
  });
  $('dropbox-dialog').addEventListener('close', () => {
    $('dropbox-authorization-code').value = '';
    $('dropbox-authorization-link').removeAttribute('href');
    $('dropbox-authorization').hidden = true;
  });
  $('dropbox-form').onsubmit = safe(async event => {
    event.preventDefault(); $('save-dropbox').disabled = true;
    try { await saveDropbox(); $('dropbox-status').textContent = 'Saved locally in .env.'; }
    finally { $('save-dropbox').disabled = false; }
  });
  $('authorize-dropbox').onclick = safe(async () => {
    $('dropbox-persistent').open = true;
    await saveDropbox(); const result = await api('/api/dropbox/authorize', 'POST', {});
    $('dropbox-authorization-link').href = result.url; $('dropbox-authorization').hidden = false;
    $('dropbox-status').textContent = 'Authorize on Dropbox, then paste the code above.';
  });
  $('exchange-dropbox').onclick = async () => {
    $('exchange-dropbox').disabled = true;
    try {
      await api('/api/dropbox/exchange', 'POST', { code: $('dropbox-authorization-code').value });
      await dropboxForm.load();
      $('dropbox-authorization-code').value = ''; $('dropbox-authorization').hidden = true;
      $('dropbox-status').textContent = 'Refresh token saved. Persistent access is ready.';
    } catch (error) { $('dropbox-status').textContent = error.message; }
    finally { $('exchange-dropbox').disabled = false; }
  };
  $('test-dropbox').onclick = async () => {
    $('test-dropbox').disabled = true; $('dropbox-status').textContent = 'Saving and checking Dropbox…';
    try { await saveDropbox(); const result = await api('/api/dropbox/check', 'POST', {}); $('dropbox-status').textContent = `Connected to ${result.name}.`; }
    catch (error) { $('dropbox-status').textContent = error.message; }
    finally { $('test-dropbox').disabled = false; }
  };
  $('credentials-form').onsubmit = safe(async event => {
    event.preventDefault(); $('save-credentials').disabled = true;
    try {
      await providersForm.save();
      await refreshConnection(); $('credentials-status').textContent = 'Saved locally. Generation connection updated.';
      toast('Credentials saved.');
    } finally { $('save-credentials').disabled = false; }
  });
  document.querySelectorAll('[data-close]').forEach(button => button.onclick = safe(() => button.dataset.close === 'element-editor' ? ($('element-details-dialog').open ? closeElementDetails() : closeElementEditor()) : button.dataset.close === 'element-details-dialog' ? closeElementDetails() : $(button.dataset.close).close()));
  let creatingProject = false;
  $('project-form').onsubmit = safe(async event => {
    event.preventDefault(); if (creatingProject) return;
    creatingProject = true; const submit = $('project-form').querySelector('[type=submit]'); submit.disabled = true;
    try { await persistDraft(); const name = $('new-project-name').value.trim();
    const created = await api('/api/projects', 'POST', { name }); projects = await api('/api/projects'); await selectProject(created.id);
    $('project-dialog').close(); toast('Project created. Start with a reference or a prompt.');
    } finally { creatingProject = false; submit.disabled = false; }
  });
  $('projects').onclick = safe(async e => { const button = e.target.closest('[data-project]'); if (button) { if (project?.id !== button.dataset.project) await selectProject(button.dataset.project); } const prompt = e.target.closest('[data-prompt]'); if (prompt) await selectPrompt(prompt.dataset.prompt); });
  $('folders').onclick = safe(async e => { const button = e.target.closest('[data-folder]'); if (button) { folder = button.dataset.folder; tab = 'assets'; activeTag = ''; renderSidebar(); renderAssets(); if (folder === 'all' && !libraryAssets.length && !humanLoading && !humanError) await loadHumanTray(); } });
  $('tag-list').onclick = e => { const button = e.target.closest('[data-tag]'); if (button) { activeTag = activeTag === button.dataset.tag ? '' : button.dataset.tag; renderSidebar(); renderAssets(); } };
  $('clear-tag').onclick = () => { activeTag = ''; renderSidebar(); renderAssets(); };
 $('search').oninput = renderAssets;
  $('asset-grid').onclick = safe(async e => {
    if (e.target.closest('[data-load-more-assets]')) { libraryVisibleLimit += 48; renderAssets(); return; }
    const human = e.target.closest('[data-human-asset]'); if (human) { selectedHumanAsset = human.dataset.humanAsset; selected = null; selectedElement = null; updateAssetCardSelection(); renderPreview(); updateElementSelection(); return; }
    const asset = e.target.closest('[data-asset]'), shot = e.target.closest('[data-shot]');
    if (asset) { selected = asset.dataset.asset; selectedHumanAsset = null; selectedElement = null; updateAssetCardSelection(); renderPreview(); updateElementSelection(); }
    if (shot) { const draft = project.shots.find(s => s.id === shot.dataset.shot); await requestHistory(draft); }
  });
  $('asset-grid').ondblclick=e=>{
    if (!e.target.closest('[data-asset], [data-human-asset]')) return;
    const asset=previewAsset();openAssetPreview(asset,asset?.human?asset.preview:asset&&assetUrl(asset));
  };
  $('asset-preview-dialog').addEventListener('close',()=>{$('asset-preview-media').innerHTML='';});
  let importHumanSelection = new Set(), importHumanProject = null;
  function updateHumanImportSelection() {
    $('library-selection-count').textContent = `${importHumanSelection.size} selected`;
    $('confirm-human-import').disabled = !importHumanSelection.size;
    $('confirm-human-import').textContent = importHumanSelection.size ? `Import ${importHumanSelection.size} asset${importHumanSelection.size === 1 ? '' : 's'}` : 'Import selected';
  }
  async function loadLibrary() {
    $('library-status').textContent = 'Loading account library…'; $('refresh-library').disabled = true;
    $('library-grid').innerHTML = ''; importHumanSelection.clear(); updateHumanImportSelection();
    try {
      const catalog = await api('/api/library');
      if (project?.id !== importHumanProject) return;
      const associated = new Set(libraryAssets.map(asset => asset.id));
      $('library-grid').innerHTML = catalog.map(a => `<label class="asset-card rh-import-card"><div class="asset-thumb">${a.type === 'Image' ? `<img src="${escape(a.preview)}" alt="">` : `<span class="media-icon">${a.type === 'Audio' ? '♫' : '▶'}</span>`}${realHumanBadge()}</div><div class="asset-card-body"><span><input type="checkbox" data-rh-pick="${escape(a.id)}" ${associated.has(a.id) ? 'disabled checked' : ''}> ${escape(a.name)}</span><small>${escape(a.type)}${associated.has(a.id) ? ' · Already in project' : ''}</small></div></label>`).join('') || '<p class="library-empty library-info">No active Real Human assets found.</p>';
      $('library-status').textContent = `${catalog.length} account asset${catalog.length === 1 ? '' : 's'} available`;
    } catch (error) { $('library-status').textContent = error.message; }
    finally { $('refresh-library').disabled = false; }
  }
  $('import-human-assets').onclick = safe(async () => { importHumanProject = project.id; $('library-dialog').showModal(); await loadLibrary(); });
  $('open-library').onclick = safe(loadHumanTray);
  $('refresh-library').onclick = safe(loadLibrary);
  $('library-grid').onchange = e => {
    const input = e.target.closest('[data-rh-pick]'); if (!input) return;
    input.checked ? importHumanSelection.add(input.dataset.rhPick) : importHumanSelection.delete(input.dataset.rhPick);
    updateHumanImportSelection();
  };
  $('confirm-human-import').onclick = safe(async () => {
    if (!importHumanSelection.size || importHumanProject !== project?.id) return;
    $('confirm-human-import').disabled = true;
    try {
      const result = await api(projectUrl('/human-assets', importHumanProject), 'POST', { ids: [...importHumanSelection] });
      await refreshProject(importHumanProject); await loadHumanTray();
      $('library-dialog').close(); toast(`${result.imported} Real Human asset${result.imported === 1 ? '' : 's'} added to this project.`);
    } finally { updateHumanImportSelection(); }
  });
  $('import-assets').onclick = () => $('file-input').click(); $('file-input').onchange = safe(e => importFiles(e.target.files));
  const dropzone = $('asset-dropzone');
  const isFileDrag = e => Array.from(e.dataTransfer?.types || []).includes('Files');
  let dragDepth = 0;
  const clearDrop = () => { dragDepth = 0; dropzone.classList.remove('dragging'); };
  dropzone.ondragenter = e => { if (isFileDrag(e)) { e.preventDefault(); dragDepth++; dropzone.classList.add('dragging'); } };
  dropzone.ondragover = e => { if (isFileDrag(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } };
  dropzone.ondragleave = e => { if (isFileDrag(e) && --dragDepth <= 0) clearDrop(); };
  dropzone.ondrop = safe(async e => { if (!isFileDrag(e)) return; e.preventDefault(); clearDrop(); await importFiles(Array.from(e.dataTransfer.files)); });
  document.addEventListener('dragover', e => { if (isFileDrag(e)) e.preventDefault(); });
  document.addEventListener('drop', e => { if (isFileDrag(e)) { e.preventDefault(); clearDrop(); } });
  window.addEventListener('dragend', clearDrop);
  for (const id of ['shot-title', 'shot-tags', 'seed']) $(id).oninput = updateDraft;
  $('shot-title').onchange = safe(async () => { if (!activeDraft?.promptId || !$('shot-title').value.trim()) return; const prompt = await api(projectUrl('/prompts/' + activeDraft.promptId), 'PATCH', { name: $('shot-title').value }); Object.assign(project.prompts.find(p => p.id === prompt.id), prompt); renderSidebar(); });
  for (const id of ['duration', 'resolution', 'ratio', 'audio']) $(id).onchange = updateDraft;
  $('model').onchange = () => {
    if (project.draft.references.length > chosenModel().references) {
      toast(`Remove references before switching: this model accepts ${chosenModel().references} reference assets.`, true);
      $('model').value = project.draft.model;
      return;
    }
    if (!chosenModel()?.supportsDraft) $('draft-mode').checked = false;
    renderDurations(); if (chosenModel()?.audio === false) $('audio').checked=false; if ($('draft-mode').checked) $('resolution').value = '480p'; updateDraft();
  };
  $('draft-mode').onchange = () => { if ($('draft-mode').checked) $('resolution').value = '480p'; updateDraft(); };
  $('provider').onchange = () => {
    // A price comparison is local. Only submission requires a configured provider.
    renderModels(); renderDurations(); if (!chosenModel()?.supportsDraft) $('draft-mode').checked=false; if (chosenModel()?.audio === false) $('audio').checked=false; if (chosenProvider()?.id === 'higgsfield') { $('draft-mode').checked = false; $('seed').value = -1; } updateDraft();
  };
  $('seed-mode').onchange = () => { if (!['random','provider-random'].includes($('seed-mode').value) && (!seedInput($('seed').value).valid || Number($('seed').value) < 0)) $('seed').value = '0'; updateDraft(); };
  $('generation-count').onchange = renderGenerate;
  $('generation-prompt').onchange=renderGenerate;
  $('generation-all-prompts').onchange=renderGenerate;
  $('generation-prompt-checklist').onchange=e=>{const id=e.target.dataset.generationPrompt;if(!id)return;e.target.checked?generationExcludedPrompts.delete(id):generationExcludedPrompts.add(id);renderGenerate();};
  $('generation-retry-errors').onchange=renderGenerate;
  $('generation-retry-count').oninput=renderGenerate;
  $('generation-preview').ontoggle = () => { generationPreviewKey = ''; void renderGenerationPreview(); };
  $('generate').onclick = safe(async () => { const id=project.id;await refreshProject(id);if(project.id!==id)throw new Error('The project changed. Reopen Generate video.');$('generation-preview').open=false;generationPreviewKey='';generationPreviewRequest++;$('generation-all-prompts').checked=false;renderGenerationScope(true);renderGenerate();$('generation-dialog').showModal(); });
  $('submit-generation').onclick = safe(async () => {
    if (!chosenProvider()?.connected) return $('connection-dialog').showModal();
    generating = true; renderGenerate(); renderJobs();
    try {
      const id=project.id,record=activeDraft;
      await persistDraft();
      if(project.id!==id||activeDraft!==record)throw new Error('The selected prompt changed. Reopen Generate video.');
      const revision=draftRevision,scope=renderGenerationScope(),selected=(project.prompts||[]).find(p=>p.id===scope.selected),draft=readDraft();
      const targets=scope.all?scope.targets:selected?[selected]:[];
      const settings=Object.fromEntries(['provider','model','duration','ratio','resolution','audio','seed','seedMode','draftMode'].map(k=>[k,draft[k]]));
      const input={draft,count:Number($('generation-count').value),allActive:scope.all,...(scope.all?{promptIds:scope.active.map(p=>p.id),selectedPromptIds:targets.map(p=>p.id)}:selected?{promptId:selected.id}:{}),drafts:targets.map(p=>({promptId:p.id,draft:generationPromptDraft(p)})),settings,retryOnError:$('generation-retry-errors').checked,maxRetries:$('generation-retry-errors').checked?Number($('generation-retry-count').value):0};
      const {jobs}=await api(projectUrl('/job-batches',id),'POST',input);
      const job=jobs.find(j=>j.draft.promptId===(record.promptId||null));
      if(job&&project.id===id&&activeDraft===record&&draftRevision===revision){activeDraft.history=true;activeDraft.baseline=fingerprint(notebookDraft(job.draft));loadDraft(job.draft);await persistDraft();}
      selectedJob=job?.id||jobs[0]?.id;
      $('generation-dialog').close();await refreshProject(id);if(project.id===id)showWorkspace('generations');
      toast(`${jobs.length} generation requests submitted${input.retryOnError?`; up to ${input.maxRetries} retries per request`:''}.`);
    }
    finally { generating = false; renderGenerate(); renderJobs(); }
  });
  $('save-asset').onclick = safe(async () => { const asset = await api(projectUrl(`/assets/${selected}`), 'PATCH', { name: $('asset-name').value, tags: tagsFrom($('asset-tags').value) }); folder = 'all'; activeTag = ''; $('search').value = ''; await refreshProject(); renderPreview(); renderReferences(); toast('Asset details saved.'); });
  $('close-asset').onclick = () => { selected = null; selectedHumanAsset = null; renderReferenceHighlights(); renderAssets(); renderPreview(); };
  $('use-reference').onclick = safe(async () => { await (selectedHumanAsset ? dropTrayAsset(null, null, selectedHumanAsset) : addReference(selected)); revealReferenceDock(); updateAssetBadges(); });
  $('reuse-prompt').onclick = safe(() => requestHistory(project.assets.find(a => a.id === selected).generation));

  $('export-payload').onclick = safe(async () => { const payload = await api(projectUrl('/payload'), 'POST', readDraft()); downloadJSON(payload, 'model-request.json'); toast('Model request exported, including attached image data.'); });
  $('edit-project-checklist').onclick = safe(() => reviewUI.editChecklist());
  document.querySelector('.take-details-tabs').onkeydown = e => {
    if (!['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return;
    const tabs = [...document.querySelectorAll('[data-take-details-tab]')], index = tabs.indexOf(document.activeElement);
    if (index < 0) return;
    e.preventDefault(); const next = e.key==='Home' ? 0 : e.key==='End' ? tabs.length-1 : (index+(e.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length;
    showTakeDetailsTab(tabs[next].dataset.takeDetailsTab); tabs[next].focus();
  };
  $('open-take-history').onclick = () => { const prompt = promptsInGeneration(project.jobs).find(p=>[p.current,...p.previous].some(j=>j.id===selectedJob)); if (prompt) openGenerationHistory(prompt.id); };
  $('generation-history-dialog').onclick = safe(async e => {
    const take = e.target.closest('[data-view-job]');
    if (!take || historyProjectId !== project?.id || !currentPromptJobs().some(j=>j.id===take.dataset.viewJob)) return;
    reviewUI.flush(); selectedJob = take.dataset.viewJob; $('generation-history-dialog').close(); renderJobs(); playGeneration(); await markTakeInspected(selectedJob);
  });
  $('generation-management').onclick = safe(async e => {
    const detailsTab = e.target.closest('[data-take-details-tab]');
    if (detailsTab) { showTakeDetailsTab(detailsTab.dataset.takeDetailsTab); return; }
    const historyLink = e.target.closest('[data-open-prompt-history]');
    if (historyLink) return openGenerationHistory(historyLink.dataset.openPromptHistory);
    const version = e.target.closest('[data-job-element]'); if (version) return openElementEditor(version.dataset.jobElement, version.dataset.jobElementVersion);
    const finalize = e.target.closest('[data-finalize]');
    if (finalize) {
      if (generating) return;
      generating = true; renderGenerate(); renderJobs();
      const id = project.id;
      try { const job = await api(projectUrl('/jobs/' + finalize.dataset.finalize + '/finalize', id), 'POST', {}); await refreshProject(id); toast(job.error || '1080p final submitted from the original draft.', Boolean(job.error)); }
      finally { generating = false; renderGenerate(); renderJobs(); }
      return;
    }
    const retry = e.target.closest('[data-retry], [data-retry-new-seed]');
    if (retry) {
      const id = project.id, source = project.jobs.find(j => j.id === (retry.dataset.retry || retry.dataset.retryNewSeed)), newSeed = retry.hasAttribute('data-retry-new-seed');
      if (!canRetryTake(source) || retryingJobs.has(source.id)) return;
      const confirmUnknown = source.status === 'submission_unknown';
      if (confirmUnknown && !confirm('The provider did not confirm the original submission. Check its console first: it may already be running or billed. Submit another request anyway?')) return;
      retryingJobs.add(source.id); renderJobs();
      try {
        await api(projectUrl('/jobs/' + source.id + '/retry', id), 'POST', { confirmUnknown, newSeed });
        await refreshProject(id); toast(newSeed || source.draft.seed < 0 ? 'Rerun submitted. The seed selected for this attempt is shown in its details.' : 'Rerun submitted using the original take and recorded seed.');
      } finally { retryingJobs.delete(source.id); if (project?.id === id) renderJobs(); }
      return;
    }
    const favorite = e.target.closest('[data-favorite]');
    if (favorite) {
      const job = project.jobs.find(j => j.id === favorite.dataset.favorite);
      const id = project.id;
      const saved = await api(projectUrl('/jobs/' + job.id, id), 'PATCH', { favorite: !job.favorite });
      if (project?.id === id) { Object.assign(project.jobs.find(j => j.id === job.id), saved); renderJobs(); } return;
    }
    const view = e.target.closest('[data-view-job]');
    if (view) { reviewUI.flush(); selectedJob = view.dataset.viewJob; renderJobs(); playGeneration(); $('generation-viewer').scrollTop = 0; await markTakeInspected(selectedJob); return; }
    const notes = e.target.closest('[data-notes]'); if (notes) { editTakeNotes(project.jobs.find(j => j.id === notes.dataset.notes)); return; }
    const inspect = e.target.closest('[data-inspect]'); if (inspect) { inspectGeneration(project.jobs.find(j => j.id === inspect.dataset.inspect)); return; }
    const copy = e.target.closest('[data-copy-take]'); if (copy) return useTakeInNewPrompt(project.jobs.find(j => j.id === copy.dataset.copyTake));
    const history = e.target.closest('[data-history]');
    if (history) {
      const job = project.jobs.find(j => j.id === history.dataset.history);
      if (job?.draft) return requestHistory(draftFromTake(job, { promptId: job.draft.promptId || activeDraft?.promptId || null }));
    }
    const refresh = e.target.closest('[data-refresh]'); if (refresh) { refresh.disabled = true; try { await refreshJob(refresh.dataset.refresh); } finally { refresh.disabled = false; } }
  });
  $('take-details-dialog').addEventListener('close', () => { $('take-details-assets').querySelectorAll('video,audio').forEach(media => media.pause()); });
  $('generation-reference-tray').onclick = e => { const button = e.target.closest('[data-inspect-snapshot]'); if (button) inspectGeneration(project.jobs.find(j => j.id === button.dataset.inspectSnapshot)); };
  $('reference-tray-toggle').onclick = () => { referenceTrayCollapsed = !referenceTrayCollapsed; localStorage.setItem('studio-reference-collapsed', String(referenceTrayCollapsed)); renderReferenceDock(); };
  $('reference-tray-expand').onclick = () => { referenceTrayExpanded = !referenceTrayExpanded; localStorage.setItem('studio-reference-expanded', String(referenceTrayExpanded)); renderReferenceDock(); };
  setInterval(async () => {
    if (liveUpdatesPaused || polling || !config.connected || !project) return;
    const jobs = project.jobs.filter(j => j.providerId && !j.assetId && ['queued', 'running'].includes(j.status));
    if (!jobs.length) { if (project.jobs.some(j => j.status === 'submitting' || j.retryPolicy?.maxRetries>0 && !j.assetId && !j.retryJobId && !j.autoRetryError && (['queued','running','download_pending'].includes(j.status) || j.status==='failed' && (j.retryAttempt||0)<j.retryPolicy.maxRetries))) await refreshProject(project.id, { background: true }); return; }
    polling = true; const id = project.id;
    try { for (const job of jobs) { if (liveUpdatesPaused) break; await refreshJob(job.id, id, { background: true }); } } catch (e) { toast(`Status update: ${e.message}`, true); } finally { polling = false; }
  }, 10000);
  // A server restart can load a newly saved key while this page remains open.
  // Recheck on focus and periodically so the UI does not remain stuck on Setup.
  const pollConnection = () => refreshConnection({ background: true });
  window.addEventListener('focus', pollConnection);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) pollConnection(); });
  setInterval(pollConnection, 5000);
  window.addEventListener('beforeunload', e => { if (draftStorage.pending || $('save-state').textContent === 'SAVING…' || $('save-state').textContent === 'NOT SAVED') { e.preventDefault(); e.returnValue = ''; } });
}
start().catch(e => toast(`Could not open the workspace: ${e.message}`, true));
