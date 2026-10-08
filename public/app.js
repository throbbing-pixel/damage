import { aliasPattern, renameAlias, fingerprint, notebookDraft } from '/prompt-state.mjs';
const $ = id => document.getElementById(id);
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let elementItems = [], editingElement = null, elementGroup = 'all', elementSource = null, sourceAssets = [], libraryForElement = false, chosenHumanAsset = null, promotingAliasId = null;
let projects = [], project = null, config, folder = 'all', selected = null, activeTag = '', tab = 'assets', editProject = false;
let draftBook = [], activeDraft = null, pendingHistory = null;
const windowId = sessionStorage.getItem('damage-window-id') || crypto.randomUUID();
sessionStorage.setItem('damage-window-id', windowId);
const bookKey = id => 'damage-drafts:' + windowId + ':' + id;
let saveTimer, draftRevision = 0, toastTimer, polling = false, generating = false;
const folderNames = { all: 'All assets' };
async function api(url, method = 'GET', data) {
  const response = await fetch(url, { method, ...(data !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) } : {}) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Request failed.');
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
  return { title: $('shot-title').value, prompt: '', referenceMode: 'asset-aliases', promptId: activeDraft?.promptId || null, tags: tagsFrom($('shot-tags').value), references: [...new Set(aliases.map(a => a.assetId))], assetAliases: aliases, sections: structuredClone(project?.draft.sections || []), entityRefs: [], referenceRoles: [], provider: $('provider').value, model: $('model').value, duration: Number($('duration').value), ratio: $('ratio').value, resolution: $('resolution').value, audio: $('audio').checked, seed: Number($('seed').value) };
}
function storeWindowDraft() {
  if (!project || !activeDraft) return;
  activeDraft.draft = structuredClone(project.draft);
  activeDraft.dirty = fingerprint(activeDraft.draft) !== activeDraft.baseline;
  localStorage.setItem(bookKey(project.id), JSON.stringify(draftBook));
  localStorage.setItem(bookKey(project.id) + ':active', activeDraft.id);
  $('save-state').textContent = activeDraft.dirty ? 'DRAFT · KEPT LOCALLY' : activeDraft.history ? 'GENERATION SNAPSHOT' : 'LOCAL DRAFT';
}
function updateDraft() {
  if (!project) return;
  project.draft = readDraft(); draftRevision++;
  try { storeWindowDraft(); } catch (e) { $('save-state').textContent = 'NOT SAVED'; toast('Could not keep this draft locally. Export it before closing this window.', true); }
  $('char-count').textContent = `${project.draft.sections.reduce((n, s) => n + s.title.length + s.text.length, 0).toLocaleString()} / 10,000`;
  $('preview-format').textContent = `${$('ratio').value} · ${$('resolution').value}`;
  renderGenerate(); renderDraftList();
}
async function persistDraft() { clearTimeout(saveTimer); storeWindowDraft(); }
function blankDraft(title, promptId) {
  return { ...project.draft, title, promptId, prompt: '', sections: [{ id: crypto.randomUUID(), title: '', text: '' }], referenceMode: 'asset-aliases', assetAliases: [], references: [], tags: [], entityRefs: [], entitySnapshots: [], referenceRoles: [] };
}
function newDraftRecord(draft, promptId, history = false) {
  const value = notebookDraft(draft); value.promptId = promptId;
  const record = { id: crypto.randomUUID(), promptId, draft: value, baseline: fingerprint(value), dirty: false, history, createdAt: new Date().toISOString() };
  draftBook.push(record); return record;
}
function loadDraft(draft) {
  project.draft = notebookDraft(draft);
  renderSections();
  $('shot-title').value = project.draft.title || ''; $('shot-tags').value = (project.draft.tags || []).join(', ');
  $('provider').value = project.draft.provider || 'modelark'; renderModels(project.draft.model); renderDurations(project.draft.duration);
  $('ratio').value = project.draft.ratio; $('resolution').value = project.draft.resolution; $('audio').checked = project.draft.audio; $('seed').value = project.draft.seed;
  $('preview-format').textContent = `${project.draft.ratio} · ${project.draft.resolution}`;
  renderReferences(); renderGenerate(); renderDraftList();
  $('char-count').textContent = `${project.draft.sections.reduce((n, s) => n + s.title.length + s.text.length, 0).toLocaleString()} / 10,000`;
}
function activateDraft(record) { activeDraft = record; loadDraft(record.draft); storeWindowDraft(); renderSidebar(); }
function renderDraftList() {
  $('draft-list').innerHTML = draftBook.map(d => `<button class="draft-button ${d.id === activeDraft?.id ? 'active' : ''}" data-draft="${d.id}"><strong>${escape(d.draft.title || 'Untitled prompt')}</strong><small>${d.dirty ? '● Draft' : d.history ? 'Generation snapshot' : 'New prompt'}</small></button>`).join('') || '<p class="hint">Your drafts stay here when you open history.</p>';
  $('new-prompt').disabled = !project;
}
async function selectPrompt(id) {
  await persistDraft();
  let record = [...draftBook].reverse().find(d => d.promptId === id && d.dirty) || [...draftBook].reverse().find(d => d.promptId === id);
  const prompt = project.prompts.find(p => p.id === id);
  if (!record) { const job = project.jobs.find(j => j.draft.promptId === id); record = newDraftRecord(job ? job.draft : blankDraft(prompt.name, id), id, Boolean(job)); }
  activateDraft(record);
}
async function requestHistory(draft) {
  await persistDraft();
  pendingHistory = structuredClone(draft);
  if (activeDraft?.dirty) $('history-dialog').showModal(); else openHistory();
}
function openHistory() {
  const record = newDraftRecord(pendingHistory, pendingHistory.promptId || activeDraft?.promptId || null, true);
  pendingHistory = null; $('history-dialog').close(); activateDraft(record); toast('Generation snapshot opened. Previous drafts remain on the left.');
}
function renderModels(value) {
  const provider = chosenProvider();
  $('model').innerHTML = (provider?.models || []).map(model => `<option value="${model.id}">${model.name}</option>`).join('');
  if (value && provider?.models.some(model => model.id === value)) $('model').value = value;
}
function renderDurations(value = Number($('duration').value) || 5) {
  const model = chosenModel();
  if (!model) return;
  $('duration').innerHTML = Array.from({ length: model.maxDuration - 3 }, (_, i) => `<option value="${i + 4}">${i + 4} seconds</option>`).join('');
  $('duration').value = Math.min(value, model.maxDuration);
  $('model-hint').textContent = model.references === 1 ? 'Text to video · One first-frame image' : 'Text to video · Up to 9 reference images';
}
function renderSidebar() {
  $('projects').innerHTML = projects.length ? projects.map(p => `<button class="project-button ${p.id === project?.id ? 'active' : ''}" data-project="${p.id}" ${p.id === project?.id ? 'aria-current="true"' : ''}><span class="project-symbol">◇</span><span>${escape(p.name)}</span></button>${p.id === project?.id ? `<div class="named-prompts">${(project.prompts || []).map(prompt => `<button data-prompt="${prompt.id}" class="${activeDraft?.promptId === prompt.id ? 'active' : ''}">≡ ${escape(prompt.name)}</button>`).join('')}</div>` : ''}`).join('') : '<p class="hint">Create a project to start collecting ideas.</p>';
  const assets = project?.assets || [];
  $('folders').innerHTML = Object.entries(folderNames).map(([key, name], i) => `<button class="folder-button ${folder === key ? 'active' : ''}" data-folder="${key}" aria-pressed="${folder === key}"><span class="folder-icon">${['▦', '▱', '✓', '⌑'][i]}</span>${name}<span class="count">${key === 'all' ? assets.length : assets.filter(a => a.folder === key).length}</span></button>`).join('');
  const tags = [...new Set([...assets, ...(project?.shots || [])].flatMap(a => a.tags))].sort();
  $('tag-list').innerHTML = tags.map(t => `<button class="tag ${activeTag === t ? 'active' : ''}" data-tag="${escape(t)}" aria-pressed="${activeTag === t}">#${escape(t)}</button>`).join('');
  $('tag-empty').hidden = Boolean(tags.length); $('clear-tag').hidden = !activeTag;
  $('export-project').disabled = !project; $('rename-project').hidden = !project;
  $('project-name').textContent = project?.name || 'Your next scene starts here.';
  $('project-crumb').textContent = project ? folderNames[folder].toUpperCase() : 'GETTING STARTED';
}
function renderAssets() {
  const query = $('search').value.toLowerCase().trim();
  $('asset-count').textContent = project?.assets.length || 0;
  $('shot-count').textContent = project?.shots.length || 0;
  $('assets-tab').classList.toggle('active', tab === 'assets'); $('shots-tab').classList.toggle('active', tab === 'shots');
  $('assets-tab').setAttribute('aria-pressed', tab === 'assets'); $('shots-tab').setAttribute('aria-pressed', tab === 'shots');
  $('search').placeholder = tab === 'assets' ? 'Search assets…' : 'Search shots…';
  $('search').setAttribute('aria-label', tab === 'assets' ? 'Search assets' : 'Search shots');
  const items = tab === 'assets' ? (project?.assets || []).filter(a =>  (!activeTag || a.tags.includes(activeTag)) && `${a.name} ${a.tags.join(' ')}`.toLowerCase().includes(query)) : (project?.shots || []).filter(s => (!activeTag || s.tags.includes(activeTag)) && `${s.title} ${s.prompt} ${s.tags.join(' ')}`.toLowerCase().includes(query));
  if (!items.length) {
    const filtering = query || activeTag;
    $('asset-grid').innerHTML = `<div class="empty-library"><span class="empty-icon">${tab === 'shots' ? '≡' : '▱'}</span><div><strong>${filtering ? 'No matches' : tab === 'shots' ? 'Your shot list starts here' : folder === 'approved' ? 'Your approved assets belong here' : folder === 'archived' ? 'Nothing archived yet' : 'A home for every reference and take'}</strong><p>${filtering ? 'Try another search or clear the tag filter.' : tab === 'shots' ? 'Save a prompt to revisit its settings and references.' : folder === 'approved' ? 'Select an imported asset and move it to Approved.' : folder === 'archived' ? 'Archived assets stay available here and can be restored.' : 'Drop images, video or audio here, or use Import assets. Organize media and reuse it through elements.'}</p></div></div>`;
    return;
  }
  $('asset-grid').innerHTML = items.map(item => tab === 'shots' ? `<button class="asset-card shot-card" data-shot="${item.id}"><div class="asset-card-body"><strong>${escape(item.title || 'Untitled shot')}</strong><p class="shot-snippet">${escape(item.prompt)}</p><p>${item.duration}s · ${escape(item.ratio)} · ${escape(item.resolution)}</p>${item.entitySnapshots?.length ? `<p>${item.entitySnapshots.map(e => '@' + escape(e.referenceId) + ' v' + e.version).join(' · ')}</p>` : ''}</div></button>` : `<button class="asset-card ${selected === item.id ? 'selected' : ''}" data-asset="${item.id}" draggable="${item.mime.startsWith('image/')}" aria-label="Select ${escape(item.name)}"><div class="asset-thumb">${item.mime.startsWith('image/') ? `<img loading="lazy" src="${assetUrl(item)}" alt="">` : item.mime.startsWith('video/') ? `<video src="${assetUrl(item)}#t=0.1" preload="metadata" muted></video>` : '<span class="media-icon">♫</span>'}<span class="badge">${item.generation ? 'GENERATION' : 'ASSET'}</span></div><div class="asset-card-body"><strong>${escape(item.name)}</strong><p>${escape(item.tags.map(t => '#' + t).join('  ') || item.mime.split('/')[0].toUpperCase())}</p></div></button>`).join('');
}
function renderPreview() {
  const asset = project?.assets.find(a => a.id === selected);
  $('preview').hidden = !asset;
  $('preview').classList.toggle('has-media', Boolean(asset));
  $('preview-label').textContent = asset ? asset.name : 'PREVIEW';
  if (!asset) {
    $('preview-content').innerHTML = `<div class="empty-preview"><div class="frame-mark"></div><h2>${project ? 'Make room for the next idea.' : 'From first idea to finished take.'}</h2><p>${project ? 'Bring in a reference, compose your shot,<br>and let the scene take shape.' : 'A project for your film. A place for your assets.<br>A prompt for what comes next.'}</p><button class="quiet" id="preview-start">${project ? '+ Import your first assets' : '+ Create your first project'}</button></div>`;
    $('preview-bottom').hidden = false;
    $('preview-start').onclick = () => project ? $('file-input').click() : openProjectDialog();
  } else {
    $('preview-content').innerHTML = asset.mime.startsWith('image/') ? `<img src="${assetUrl(asset)}" alt="${escape(asset.name)}">` : asset.mime.startsWith('video/') ? `<video src="${assetUrl(asset)}" controls playsinline></video>` : `<audio src="${assetUrl(asset)}" controls></audio>`;
    $('preview-bottom').hidden = true;
  }
  renderInspector();
}
function renderInspector() {
  const asset = project?.assets.find(a => a.id === selected);
  $('asset-inspector').hidden = !asset;
  $('asset-selection-empty').hidden = Boolean(asset);
  if (!asset) return;
  $('asset-name').value = asset.name; $('asset-tags').value = asset.tags.join(', ');
  $('download-asset').href = assetUrl(asset) + '?download';
  $('use-reference').disabled = !asset.mime.startsWith('image/');
  $('use-reference').title = 'Create an element from this image';
  $('reuse-prompt').hidden = !asset.generation;
  $('asset-details').textContent = `${(asset.size / 1024 / 1024).toFixed(2)} MB · ${asset.mime.split('/')[1].toUpperCase()} · ${new Date(asset.createdAt).toLocaleDateString()}`;
}
function elementBinding(element) {
  const source = element.source;
  return { id: element.referenceId, elementId: element.id, assetId: source.assetId, source: source.type, ...(source.type === 'local' ? { sourceProjectId: source.projectId } : {}), mediaType: source.mediaType, name: source.name };
}
function sourcePreview(source) { return source?.type === 'human' ? `/api/library/${encodeURIComponent(source.assetId)}/preview` : source ? projectUrl(`/assets/${source.assetId}/file`, source.projectId) : ''; }
function bindingSource(alias) { return { type: alias.source || 'local', projectId: alias.sourceProjectId || project.id, assetId: alias.assetId, name: alias.name || project.assets.find(a => a.id === alias.assetId)?.name || alias.assetId, mediaType: alias.mediaType || 'Image' }; }
function availableElements() { return elementItems.filter(e => e.scope === 'shared' || e.projectId === project?.id); }
function renderReferences() {
  $('add-prompt-asset').innerHTML = '<option value="">Choose an element…</option>' + availableElements().map(e => `<option value="${e.id}">${escape(e.name)} · @${escape(e.referenceId)}</option>`).join('');
  $('attach-prompt-asset').disabled = !project || !availableElements().length;
  $('prompt-assets').innerHTML = (project?.draft.assetAliases || []).map((alias, i) => {
    const source = bindingSource(alias);
    return `<article class="prompt-asset" data-alias="${i}">${source.mediaType === 'Image' ? `<img src="${sourcePreview(source)}" alt="${escape(source.name)}">` : `<span class="media-icon">${source.mediaType === 'Audio' ? '♫' : '▶'}</span>`}<strong>@${escape(alias.id)}</strong><p class="hint">${escape(source.name)}</p>${alias.elementId ? '<button data-edit-element class="quiet">Edit element</button><button data-update-element class="quiet">Refresh mapping</button>' : '<button data-create-element class="quiet">Create element</button>'}<button data-remove-alias class="text-button">Remove</button></article>`;
  }).join('') || '<p class="hint">Create or choose an element, then refer to its @ID in your sections.</p>';
}
function attachElement(id) {
  const element = availableElements().find(e => e.id === id); if (!element) throw new Error('Choose an available element.');
  if (project.draft.assetAliases.some(a => a.elementId === id)) return toast('This element is already in the prompt.');
  const binding = elementBinding(element), base = binding.id; let n = 2;
  while (project.draft.assetAliases.some(a => a.id === binding.id)) binding.id = base + '-' + n++;
  project.draft.assetAliases.push(binding); updateDraft(); renderReferences(); toast(`Added @${binding.id}.`);
}
function applyElement(draft, element) {
  let value = structuredClone(draft);
  for (const binding of value.assetAliases.filter(a => a.elementId === element.id)) {
    value = renameAlias(value, binding.id, element.referenceId);
    Object.assign(value.assetAliases.find(a => a.elementId === element.id), elementBinding(element));
  }
  return value;
}
function renderElementList() {
  const filter = $('element-filter').value;
  const items = availableElements().filter(e => (elementGroup === 'all' || e.group === elementGroup) && (filter === 'shared' ? e.scope === 'shared' : filter === 'project' ? e.projectId === project?.id : true));
  $('element-list').innerHTML = items.map(e => `<button class="asset-card" data-element="${e.id}"><div class="asset-thumb">${e.source.mediaType === 'Image' ? `<img src="${sourcePreview(e.source)}" alt="">` : '<span class="media-icon">▶</span>'}</div><div class="asset-card-body"><strong>${escape(e.name)}</strong><p>@${escape(e.referenceId)} · ${e.scope === 'shared' ? 'Shared' : 'Project'} · ${escape(e.group)}</p></div></button>`).join('') || '<p class="hint">Create an element with a local image or a Real Human asset.</p>';
  document.querySelectorAll('[data-element-group]').forEach(b => b.classList.toggle('active', b.dataset.elementGroup === elementGroup));
}
async function loadSourceAssets(id, chosen) {
  const owner = id === project?.id ? project : await api(projectUrl('', id)); sourceAssets = owner.assets.filter(a => a.mime.startsWith('image/'));
  $('element-local-asset').innerHTML = '<option value="">Choose an image…</option>' + sourceAssets.map(a => `<option value="${a.id}">${escape(a.name)}</option>`).join('');
  if (chosen) $('element-local-asset').value = chosen;
}
function renderElementSource() {
  $('element-source-name').textContent = elementSource ? `${elementSource.type === 'human' ? 'Real Human' : 'Local image'} · ${elementSource.name}` : 'Choose an asset for this element.';
  $('element-source-preview').innerHTML = elementSource ? elementSource.mediaType === 'Image' ? `<img src="${sourcePreview(elementSource)}" alt="${escape(elementSource.name)}">` : elementSource.mediaType === 'Video' ? `<video src="${sourcePreview(elementSource)}" controls></video>` : `<audio src="${sourcePreview(elementSource)}" controls></audio>` : '';
}
async function loadElement(id, source) {
  promotingAliasId = null; const element = elementItems.find(e => e.id === id); editingElement = element?.id || null; elementSource = structuredClone(element?.source || source || null);
  $('element-editor-title').textContent = element ? 'Edit element' : 'New element';
  $('element-name').value = element?.name || ''; $('element-reference-id').value = element?.referenceId || '';
  $('element-group').value = element?.group || (elementGroup === 'all' ? 'characters' : elementGroup); $('element-scope').value = element?.scope || 'project';
  $('element-source-project').innerHTML = projects.map(p => `<option value="${p.id}">${escape(p.name)}</option>`).join('');
  $('element-source-project').value = elementSource?.projectId || project?.id || '';
  if (project) await loadSourceAssets($('element-source-project').value, elementSource?.type === 'local' ? elementSource.assetId : null);
  $('use-element').disabled = !element || !project; $('save-element').disabled = !project; renderElementSource();
}
function renderGenerate() {
  const ready = Boolean(project?.draft.sections?.some(s => s.text.trim()));
  $('generate').disabled = !project || !ready || generating;
  $('generate').textContent = generating ? 'Submitting…' : 'Generate video ↗';
  $('submit-generation').disabled = !ready || generating || !config.connected;
  $('submit-generation').textContent = generating ? 'Submitting…' : 'Generate video';
  $('import-assets').disabled = !project; $('export-payload').disabled = !ready;
  for (const id of ['shot-title', 'shot-tags', 'provider', 'model', 'duration', 'resolution', 'ratio', 'audio', 'seed', 'add-section']) $(id).disabled = !project;
}
function renderJobs() {
  const jobs = project?.jobs || [];
  const reviewed = JSON.parse(localStorage.getItem('damage-reviewed:' + project?.id) || '{}');
  $('generation-indicators').innerHTML = `${generating || jobs.some(j => ['queued', 'running', 'submitting'].includes(j.status)) ? '<i class="generation-spinner" title="Running"></i>' : ''}${jobs.some(j => ['succeeded', 'completed'].includes(j.status) && reviewed[j.id] !== j.status) ? '<i class="review-dot success" title="Completed takes to review"></i>' : ''}${jobs.some(j => ['failed', 'cancelled', 'expired', 'submission_unknown'].includes(j.status) && reviewed[j.id] !== j.status) ? '<i class="review-dot failure" title="Errors to review"></i>' : ''}`;
  $('job-count').textContent = `${project?.jobs.length || 0} TAKES`;
  $('jobs').innerHTML = project?.jobs.length ? project.jobs.map(j => `<div class="job ${j.error ? 'error' : ''}"><strong>${escape(j.draft.title || 'Untitled take')}</strong><p><span class="job-status">${escape(j.status.replaceAll('_', ' '))}</span> · ${j.draft.duration}s · ${escape(j.draft.ratio)}</p>${j.draft.entitySnapshots?.length ? `<p>${j.draft.entitySnapshots.map(e => '@' + escape(e.referenceId) + ' v' + e.version).join(' · ')}</p>` : ''}${!['queued', 'running', 'submitting'].includes(j.status) && reviewed[j.id] !== j.status ? `<button data-review="${j.id}">Mark reviewed</button>` : ''}${j.error ? `<p class="error-message">${escape(j.error)}</p>` : ''}<button data-history="${j.id}">Open prompt</button>${j.assetId ? `<button data-result="${j.assetId}">View take ↗</button>` : j.providerId && !['failed', 'cancelled', 'expired'].includes(j.status) ? `<button data-refresh="${j.id}">Refresh status</button>` : ''}</div>`).join('') : '<p class="hint">Generated takes arrive in Inbox for review.</p>';
}
function renderAll() { renderSidebar(); renderAssets(); renderPreview(); renderJobs(); renderGenerate(); renderElementList(); renderDraftList(); renderReferences(); }
async function selectProject(id) {
  if (project) await persistDraft();
  project = await api(projectUrl('', id)); project.prompts ||= []; selected = null; activeTag = ''; folder = 'all'; $('search').value = '';
  if (!project.prompts.length) { const prompt = await api(projectUrl('/prompts'), 'POST', { name: 'Untitled prompt' }); project.prompts.push(prompt); }
  draftBook = JSON.parse(localStorage.getItem(bookKey(id)) || '[]');
  const latest = project.jobs.find(j => j.draft.promptId === project.prompts[0].id);
  activeDraft = draftBook.find(d => d.id === localStorage.getItem(bookKey(id) + ':active')) || draftBook.at(-1) || newDraftRecord(latest?.draft || blankDraft(project.prompts[0].name, project.prompts[0].id), project.prompts[0].id, Boolean(latest));
  localStorage.setItem('damage-project', id); activateDraft(activeDraft); renderAll(); await loadElement(null);
}
function openProjectDialog(rename = false) { editProject = rename; $('project-dialog-title').textContent = rename ? 'Rename project' : 'New project'; $('new-project-name').value = rename ? project.name : ''; $('project-dialog').showModal(); $('new-project-name').focus(); }
async function refreshProject(id = project?.id) {
  if (!id) return;
  const fresh = await api(projectUrl('', id));
  projects = projects.map(p => p.id === id ? fresh : p);
  if (project?.id === id) { const draft = project.draft; project = fresh; project.draft = draft; renderSidebar(); renderAssets(); renderJobs(); renderReferences(); }
}
function downloadJSON(value, name) { const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' })); const a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
async function importFiles(files) {
  if (!files?.length) return;
  if (!project) return toast('Create a project before importing assets.', true);
  const id = project.id; let imported = 0;
  $('import-assets').disabled = true;
  try {
    for (const file of files) {
      if (file.size > 100 * 1024 * 1024) { toast(`${file.name} is over the 100 MB limit.`, true); continue; }
      const response = await fetch(projectUrl(`/assets?name=${encodeURIComponent(file.name)}`, id), { method: 'POST', headers: { 'Content-Type': file.type === 'audio/x-wav' ? 'audio/wav' : file.type }, body: file });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      imported++; if (project?.id === id) selected = result.id;
    }
    toast(`${imported} asset${imported === 1 ? '' : 's'} imported to the asset library.`);
  } finally { if (project?.id === id) { folder = 'all'; tab = 'assets'; activeTag = ''; $('search').value = ''; } await refreshProject(id); renderPreview(); renderGenerate(); $('file-input').value = ''; }
}
async function addReference(id) {
  const asset = project.assets.find(a => a.id === id); if (!asset?.mime.startsWith('image/')) throw new Error('Choose an image asset.');
  $('manage-elements').click(); await loadElement(null, { type: 'local', projectId: project.id, assetId: id, name: asset.name, mediaType: 'Image' });
  $('element-name').value = asset.name.replace(/\.[^.]+$/, '');
  $('element-reference-id').value = ('image-' + asset.name.replace(/\.[^.]+$/, '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-')).slice(0, 48);
  $('element-management').scrollIntoView({ block: 'start' });
}
function updateMentions(input, menu) {
  const match = /(?:^|[^a-z0-9_@])@([a-z0-9_-]*)$/.exec(input.value.slice(0, input.selectionStart));
  menu.hidden = !match;
  menu.innerHTML = match ? project.draft.assetAliases.filter(a => a.id.startsWith(match[1])).map(a => `<button data-section-mention="${escape(a.id)}">@${escape(a.id)}</button>`).join('') || '<p class="hint">Attach an asset on the right to use its @ID.</p>' : '';
}
async function refreshJob(id, projectId = project.id) { await api(projectUrl(`/jobs/${id}/refresh`, projectId), 'POST', {}); await refreshProject(projectId); }

function applyConnectionState(nextConfig) {
  const changed = config && config.connected !== nextConfig.connected;
  config = nextConfig;
  $('connection-label').textContent = config.connected ? 'Connected' : 'Setup';
  document.querySelector('.connection-dot').classList.toggle('connected', config.connected);
  $('connection-description').textContent = config.connected ? 'Damage has a configured video service. Add or manage service connections here as the studio expands.' : 'Projects, imports and prompting work now. Configure a video service when you are ready to generate.';
  $('provider-state').textContent = config.connected ? `${config.providers.filter(provider => provider.connected).length} connected · Ready to submit.` : 'No video service connected.';
  $('connection-list').innerHTML = config.providers.map(provider => `<div class="setting-row"><span>${escape(provider.name)}</span><strong>${provider.connected ? 'Connected' : 'Setup required'}</strong></div>`).join('');
  const providerIds = config.providers.map(provider => provider.id).join(',');
  const optionIds = [...$('provider').options].map(option => option.value).join(',');
  if (providerIds !== optionIds) {
    const selectedProvider = project?.draft.provider || $('provider').value || config.providers[0]?.id;
    $('provider').innerHTML = config.providers.map(provider => `<option value="${provider.id}">${provider.name}</option>`).join('');
    if (config.providers.some(provider => provider.id === selectedProvider)) $('provider').value = selectedProvider;
    renderModels(project?.draft.model); renderDurations(project?.draft.duration);
  }
  renderGenerate();
  if (changed) toast(config.connected ? 'Video service connected.' : 'No video service is currently connected.', !config.connected);
}
async function refreshConnection() {
  try { applyConnectionState(await api('/api/config')); }
  catch (error) {
    $('connection-label').textContent = 'Unavailable';
    $('provider-state').textContent = 'Damage cannot reach its local server. Reload after restarting it.';
  }
}

function renderSections() {
  const sections = project?.draft.sections || [];
  $('prompt-sections').innerHTML = sections.map((s, i) => `<section class="prompt-section" data-section="${i}"><div class="panel-heading"><span class="cell-number">${i + 1}</span><input data-section-title value="${escape(s.title)}" maxlength="80" placeholder="Optional heading" aria-label="Heading for section ${i + 1}"><button data-move-section="-1" ${i === 0 ? 'disabled' : ''} aria-label="Move section ${i + 1} up">↑</button><button data-move-section="1" ${i === sections.length - 1 ? 'disabled' : ''} aria-label="Move section ${i + 1} down">↓</button><button data-remove-section aria-label="Delete section ${i + 1}">×</button></div><textarea data-section-text rows="5" maxlength="10000" aria-label="Text for section ${i + 1}" placeholder="Write your prompt. Type @ for a prompt asset…">${escape(s.text)}</textarea><div class="section-mentions" hidden></div><button data-insert-section class="text-button">+ Insert section below</button></section>`).join('');
}
async function start() {
  const initialConfig = await api('/api/config'); projects = await api('/api/projects'); elementItems = await api('/api/elements');
  applyConnectionState(initialConfig);
  const savedId = localStorage.getItem('damage-project') || localStorage.getItem('video-prompting-project');
  if (projects.length) await selectProject(projects.some(p => p.id === savedId) ? savedId : projects[0].id); else renderAll();
  function showManagement(mode) {
    for (const type of ['assets', 'elements', 'generations']) { $(type === 'assets' ? 'asset-management' : type === 'elements' ? 'element-management' : 'generation-management').hidden = mode !== type; $('manage-' + type).classList.toggle('active', type === mode); $('manage-' + type).setAttribute('aria-pressed', type === mode); }
    renderElementList();
    if (mode === 'elements') api('/api/elements').then(items => { elementItems = items; renderElementList(); renderReferences(); }).catch(e => toast(e.message, true));
  }
  for (const type of ['assets', 'elements', 'generations']) $('manage-' + type).onclick = () => showManagement(type);
  $('manage-prompt-elements').onclick = () => $('manage-elements').click();
  $('element-filter').onchange = renderElementList;
  $('element-groups').onclick = e => { const b = e.target.closest('[data-element-group]'); if (b) { elementGroup = b.dataset.elementGroup; renderElementList(); } };
  $('element-list').onclick = safe(async e => { const b = e.target.closest('[data-element]'); if (b) await loadElement(b.dataset.element); });
  $('new-element').onclick = safe(() => loadElement(null));
  $('element-source-project').onchange = safe(() => loadSourceAssets($('element-source-project').value));
  $('element-local-asset').onchange = () => { const a = sourceAssets.find(a => a.id === $('element-local-asset').value); elementSource = a ? { type: 'local', projectId: $('element-source-project').value, assetId: a.id, name: a.name, mediaType: 'Image' } : null; renderElementSource(); };
  $('save-element').onclick = safe(async () => {
    const value = { name: $('element-name').value, referenceId: $('element-reference-id').value.trim().replace(/^@/, ''), group: $('element-group').value, scope: $('element-scope').value, projectId: project.id, source: elementSource };
    if (editingElement) applyElement(project.draft, { ...value, id: editingElement });
    if (promotingAliasId) renameAlias(project.draft, promotingAliasId, value.referenceId);
    const saved = await api('/api/elements' + (editingElement ? '/' + editingElement : ''), editingElement ? 'PATCH' : 'POST', value);
    if (promotingAliasId) { project.draft = renameAlias(project.draft, promotingAliasId, saved.referenceId); Object.assign(project.draft.assetAliases.find(a => a.id === saved.referenceId), elementBinding(saved)); }
    project.draft = applyElement(project.draft, saved); renderSections(); updateDraft(); elementItems = await api('/api/elements'); renderReferences(); renderElementList(); await loadElement(saved.id); toast('Element saved.');
  });
  $('use-element').onclick = safe(() => attachElement(editingElement));
  $('new-prompt').onclick = () => { $('new-prompt-name').value = ''; $('prompt-name-dialog').showModal(); };
  $('prompt-name-form').onsubmit = safe(async e => { e.preventDefault(); await persistDraft(); const prompt = await api(projectUrl('/prompts'), 'POST', { name: $('new-prompt-name').value }); project.prompts.push(prompt); activateDraft(newDraftRecord(blankDraft(prompt.name, prompt.id), prompt.id)); $('prompt-name-dialog').close(); });
  $('draft-list').onclick = safe(async e => { const b = e.target.closest('[data-draft]'); if (b) { await persistDraft(); activateDraft(draftBook.find(d => d.id === b.dataset.draft)); } });
  $('cancel-history').onclick = () => { pendingHistory = null; $('history-dialog').close(); };
  $('open-history').onclick = openHistory;
  $('attach-prompt-asset').onclick = safe(() => attachElement($('add-prompt-asset').value));
  $('prompt-assets').onclick = safe(async e => {
    const box = e.target.closest('[data-alias]'); if (!box) return; const binding = project.draft.assetAliases[box.dataset.alias];
    if (e.target.closest('[data-edit-element]')) { $('manage-elements').click(); await loadElement(binding.elementId); $('element-management').scrollIntoView({ block: 'start' }); }
    if (e.target.closest('[data-create-element]')) { $('manage-elements').click(); await loadElement(null, bindingSource(binding)); promotingAliasId = binding.id; $('element-reference-id').value = binding.id; $('element-name').value = binding.name || binding.id; }
    if (e.target.closest('[data-update-element]')) { elementItems = await api('/api/elements'); const element = elementItems.find(e => e.id === binding.elementId); if (!element) throw new Error('Element no longer available.'); project.draft = applyElement(project.draft, element); renderSections(); updateDraft(); renderReferences(); }
    if (e.target.closest('[data-remove-alias]')) { project.draft.assetAliases.splice(Number(box.dataset.alias), 1); updateDraft(); renderReferences(); }
  });
  $('asset-grid').ondragstart = e => { const card = e.target.closest('[data-asset]'); if (card?.draggable) e.dataTransfer.setData('application/x-damage-asset', card.dataset.asset); };
  $('prompt-asset-panel').ondragover = e => { if (Array.from(e.dataTransfer.types).includes('application/x-damage-asset')) e.preventDefault(); };
  $('prompt-asset-panel').ondrop = safe(e => { const id = e.dataTransfer.getData('application/x-damage-asset'); if (id) { e.preventDefault(); addReference(id); } });
  function addSection(after = project.draft.sections.length - 1) { if (project.draft.sections.length >= 20) return toast('Use up to 20 sections per prompt.', true); project.draft.sections.splice(after + 1, 0, { id: crypto.randomUUID(), title: '', text: '' }); renderSections(); updateDraft(); }
  $('add-section').onclick = () => addSection();
  $('prompt-sections').oninput = e => { const box = e.target.closest('[data-section]'); if (!box) return; const section = project.draft.sections[box.dataset.section]; if (e.target.hasAttribute('data-section-title')) section.title = e.target.value; else if (e.target.hasAttribute('data-section-text')) { section.text = e.target.value; updateMentions(e.target, box.querySelector('.section-mentions')); } updateDraft(); };
  $('prompt-sections').onkeydown = e => { if (e.key === 'Escape') e.target.closest('[data-section]')?.querySelector('.section-mentions').setAttribute('hidden', ''); };
  $('prompt-sections').onmousedown = e => { if (e.target.closest('[data-section-mention]')) e.preventDefault(); };
  $('prompt-sections').onclick = e => {
    const box = e.target.closest('[data-section]'); if (!box) return; const i = Number(box.dataset.section), sections = project.draft.sections;
    if (e.target.closest('[data-remove-section]')) { sections.splice(i, 1); renderSections(); updateDraft(); }
    const move = e.target.closest('[data-move-section]'); if (move) { const to = i + Number(move.dataset.moveSection); [sections[i], sections[to]] = [sections[to], sections[i]]; renderSections(); updateDraft(); }
    if (e.target.closest('[data-insert-section]')) addSection(i);
    const b = e.target.closest('[data-section-mention]'); if (b) { const input = box.querySelector('textarea'), end = input.selectionStart, start = input.value.slice(0, end).lastIndexOf('@'); input.setRangeText('@' + b.dataset.sectionMention + ' ', start, end, 'end'); sections[i].text = input.value; box.querySelector('.section-mentions').hidden = true; input.focus(); updateDraft(); }
  };
  await loadElement(null);
  $('new-project').onclick = () => openProjectDialog(); $('rename-project').onclick = () => openProjectDialog(true);
  $('connection').onclick = safe(async () => {
    const settings = await api('/api/settings');
    for (const [id, key] of Object.entries({ 'settings-api-key': 'ARK_API_KEY', 'settings-access-key': 'BYTEPLUS_ACCESS_KEY', 'settings-secret-key': 'BYTEPLUS_SECRET_KEY', 'settings-project': 'BYTEPLUS_PROJECT_NAME' })) $(id).value = settings[key];
    $('credentials-status').textContent = '';
    $('connection-dialog').showModal();
  });
  const dropboxFields = { 'dropbox-token': 'DROPBOX_ACCESS_TOKEN', 'dropbox-app-key': 'DROPBOX_APP_KEY', 'dropbox-app-secret': 'DROPBOX_APP_SECRET', 'dropbox-refresh-token': 'DROPBOX_REFRESH_TOKEN', 'dropbox-folder': 'DROPBOX_FOLDER' };
  $('configure-dropbox').onclick = safe(async () => {
    const settings = await api('/api/settings');
    for (const [id, key] of Object.entries(dropboxFields)) $(id).value = settings[key] || (key === 'DROPBOX_FOLDER' ? '/DAMAGE' : '');
    $('dropbox-status').textContent = ''; $('dropbox-dialog').showModal();
  });
  async function saveDropbox() {
    const values = Object.fromEntries(Object.entries(dropboxFields).map(([id, key]) => [key, $(id).value]));
    await api('/api/settings', 'POST', values);
  }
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
      const settings = await api('/api/settings');
      for (const [id, key] of Object.entries(dropboxFields)) $(id).value = settings[key] || '';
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
      await api('/api/settings', 'POST', { ARK_API_KEY: $('settings-api-key').value, BYTEPLUS_ACCESS_KEY: $('settings-access-key').value, BYTEPLUS_SECRET_KEY: $('settings-secret-key').value, BYTEPLUS_PROJECT_NAME: $('settings-project').value || 'default' });
      await refreshConnection(); $('credentials-status').textContent = 'Saved locally. Generation connection updated.';
      toast('Credentials saved.');
    } finally { $('save-credentials').disabled = false; }
  });
  document.querySelectorAll('[data-close]').forEach(button => button.onclick = () => $(button.dataset.close).close());
  $('project-form').onsubmit = safe(async event => {
    event.preventDefault(); const name = $('new-project-name').value.trim();
    if (editProject) { await persistDraft(); const draft = project.draft; project = await api(projectUrl(), 'PATCH', { name }); project.draft = draft; projects = await api('/api/projects'); renderAll(); }
    else { const created = await api('/api/projects', 'POST', { name }); projects = await api('/api/projects'); await selectProject(created.id); }
    $('project-dialog').close(); toast(editProject ? 'Project renamed.' : 'Project created. Start with a reference or a prompt.');
  });
  $('projects').onclick = safe(async e => { const button = e.target.closest('[data-project]'); if (button) await selectProject(button.dataset.project); const prompt = e.target.closest('[data-prompt]'); if (prompt) await selectPrompt(prompt.dataset.prompt); });
  $('folders').onclick = e => { const button = e.target.closest('[data-folder]'); if (button) { folder = button.dataset.folder; tab = 'assets'; renderSidebar(); renderAssets(); } };
  $('tag-list').onclick = e => { const button = e.target.closest('[data-tag]'); if (button) { activeTag = activeTag === button.dataset.tag ? '' : button.dataset.tag; renderSidebar(); renderAssets(); } };
  $('clear-tag').onclick = () => { activeTag = ''; renderSidebar(); renderAssets(); };
  $('assets-tab').onclick = () => { tab = 'assets'; renderAssets(); }; $('shots-tab').onclick = () => { tab = 'shots'; renderAssets(); }; $('search').oninput = renderAssets;
  $('asset-grid').onclick = safe(async e => {
    const asset = e.target.closest('[data-asset]'), shot = e.target.closest('[data-shot]');
    if (asset) { selected = asset.dataset.asset; renderAssets(); renderPreview(); }
    if (shot) { const draft = project.shots.find(s => s.id === shot.dataset.shot); await requestHistory(draft); }
  });
  let libraryAssets = [];
  async function loadLibrary() {
    $('library-status').textContent = 'Loading authorized assets…'; $('refresh-library').disabled = true;
    try {
      libraryAssets = await api('/api/library');
      $('library-grid').innerHTML = libraryAssets.map(a => `<button class="asset-card" data-library="${escape(a.id)}"><div class="asset-thumb">${a.type === 'Image' ? `<img src="${escape(a.preview)}" alt="">` : '<span class="media-icon">▶</span>'}</div><div class="asset-card-body"><strong>${escape(a.name)}</strong><p>${escape(a.type)} · Active</p></div></button>`).join('');
      $('library-status').textContent = libraryAssets.length ? `${libraryAssets.length} authorized assets. Select one to preview.` : 'No active Real Human assets found in this resource project.';
    } catch (error) { $('library-status').textContent = error.message; }
    finally { $('refresh-library').disabled = false; }
  }
  $('open-library').onclick = safe(async () => { $('library-preview').innerHTML = ''; libraryForElement = false; $('use-human-element').hidden = true; $('library-dialog').showModal(); await loadLibrary(); });
  $('select-human-element').onclick = safe(async () => { libraryForElement = true; chosenHumanAsset = null; $('use-human-element').hidden = true; $('library-preview').innerHTML = ''; $('library-dialog').showModal(); await loadLibrary(); });
  $('use-human-element').onclick = () => { elementSource = { type: 'human', assetId: chosenHumanAsset.id, name: chosenHumanAsset.name, mediaType: chosenHumanAsset.type }; $('element-local-asset').value = ''; renderElementSource(); $('library-dialog').close(); };
  $('refresh-library').onclick = safe(loadLibrary);
  $('library-grid').onclick = e => {
    const button = e.target.closest('[data-library]'); if (!button) return;
    const asset = libraryAssets.find(a => a.id === button.dataset.library); chosenHumanAsset = asset; $('use-human-element').hidden = !libraryForElement;
    $('library-preview').innerHTML = `${asset.type === 'Image' ? `<img src="${escape(asset.preview)}" alt="${escape(asset.name)}">` : asset.type === 'Video' ? `<video src="${escape(asset.preview)}" controls playsinline></video>` : `<audio src="${escape(asset.preview)}" controls></audio>`}<p class="hint">${escape(asset.name)}</p><label>Generation reference<input readonly value="asset://${escape(asset.id)}" aria-label="Generation reference"></label>`;
  };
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
      toast(`Remove references before switching: this model accepts ${chosenModel().references} image.`, true);
      $('model').value = project.draft.model;
      return;
    }
    renderDurations(); updateDraft();
  };
  $('provider').onchange = () => {
    const previous = project.draft.provider || 'modelark';
    const provider = chosenProvider();
    if (!provider?.connected) {
      toast('Configure this video service before selecting it.', true);
      $('provider').value = previous;
      return;
    }
    renderModels(); renderDurations(); updateDraft();
  };
  $('generate').onclick = () => { renderGenerate(); $('generation-dialog').showModal(); };
  $('submit-generation').onclick = safe(async () => {
    if (!config.connected) return $('connection-dialog').showModal();
    generating = true; renderGenerate(); renderJobs();
    try { await persistDraft(); const id = project.id, revision = draftRevision, record = activeDraft; const job = await api(projectUrl('/jobs', id), 'POST', readDraft()); if (project.id === id && activeDraft === record && draftRevision === revision) { activeDraft.history = true; activeDraft.baseline = fingerprint(notebookDraft(job.draft)); loadDraft(job.draft); await persistDraft(); } $('generation-dialog').close(); await refreshProject(id); toast(job.error || 'Generation submitted. The take will arrive in Inbox.', Boolean(job.error)); }
    finally { generating = false; renderGenerate(); renderJobs(); }
  });
  $('save-asset').onclick = safe(async () => { const asset = await api(projectUrl(`/assets/${selected}`), 'PATCH', { name: $('asset-name').value, tags: tagsFrom($('asset-tags').value) }); folder = 'all'; activeTag = ''; $('search').value = ''; await refreshProject(); renderPreview(); renderReferences(); toast('Asset details saved.'); });
  $('close-asset').onclick = () => { selected = null; renderAssets(); renderPreview(); };
  $('use-reference').onclick = safe(() => addReference(selected));
  $('reuse-prompt').onclick = safe(() => requestHistory(project.assets.find(a => a.id === selected).generation));
  $('export-project').onclick = safe(async () => { await persistDraft(); downloadJSON({ ...await api(projectUrl()), draft: structuredClone(project.draft) }, `${project.name}.json`); });
  $('export-payload').onclick = safe(async () => { const payload = await api(projectUrl('/payload'), 'POST', readDraft()); downloadJSON(payload, 'model-request.json'); toast('Model request exported, including attached image data.'); });
  $('jobs').onclick = safe(async e => { const history = e.target.closest('[data-history]'); if (history) await requestHistory(project.jobs.find(j => j.id === history.dataset.history).draft); const review = e.target.closest('[data-review]'); if (review) { const reviewed = JSON.parse(localStorage.getItem('damage-reviewed:' + project.id) || '{}'); reviewed[review.dataset.review] = project.jobs.find(j => j.id === review.dataset.review).status; localStorage.setItem('damage-reviewed:' + project.id, JSON.stringify(reviewed)); renderJobs(); } const result = e.target.closest('[data-result]'), refresh = e.target.closest('[data-refresh]'); if (result) { selected = result.dataset.result; folder = 'all'; tab = 'assets'; renderAll(); } if (refresh) { refresh.disabled = true; try { await refreshJob(refresh.dataset.refresh); } finally { refresh.disabled = false; } } });
  setInterval(async () => {
    if (polling || !config.connected || !project) return;
    const jobs = project.jobs.filter(j => j.providerId && !j.assetId && ['queued', 'running'].includes(j.status));
    if (!jobs.length) return;
    polling = true; const id = project.id;
    try { for (const job of jobs) await refreshJob(job.id, id); } catch (e) { toast(`Status update: ${e.message}`, true); } finally { polling = false; }
  }, 10000);
  // A server restart can load a newly saved key while this page remains open.
  // Recheck on focus and periodically so the UI does not remain stuck on Setup.
  window.addEventListener('focus', refreshConnection);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshConnection(); });
  setInterval(refreshConnection, 5000);
  window.addEventListener('beforeunload', e => { if ($('save-state').textContent === 'SAVING…' || $('save-state').textContent === 'NOT SAVED') { e.preventDefault(); e.returnValue = ''; } });
}
start().catch(e => toast(`Could not open the workspace: ${e.message}`, true));
