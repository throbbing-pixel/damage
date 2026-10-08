const $ = id => document.getElementById(id);
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let entityItems = [], editingEntity = null, viewingEntityVersion = null;
let projects = [], project = null, config, folder = 'all', selected = null, activeTag = '', tab = 'assets', editProject = false;
let saveTimer, saveQueue = Promise.resolve(), draftRevision = 0, toastTimer, polling = false, generating = false;
const folderNames = { all: 'All assets', inbox: 'Inbox', approved: 'Approved assets', archived: 'Archived assets' };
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
  return { title: $('shot-title').value, prompt: $('prompt').value, tags: tagsFrom($('shot-tags').value), references: [...(project?.draft.references || [])], entityRefs: [...(project?.draft.entityRefs || [])], provider: $('provider').value, model: $('model').value, duration: Number($('duration').value), ratio: $('ratio').value, resolution: $('resolution').value, audio: $('audio').checked, seed: Number($('seed').value) };
}
function updateDraft() {
  if (!project) return;
  project.draft = readDraft();
  for (const entity of entityItems.filter(e => e.scope === 'general' || e.projectId === project.id)) {
    if (new RegExp(`@${entity.referenceId}\\b`).test(project.draft.prompt) && !project.draft.entityRefs.some(r => r.id === entity.id)) project.draft.entityRefs.push({ id: entity.id, version: entity.version });
  }
  draftRevision++; renderEntityContext();
  $('save-state').textContent = 'SAVING…'; $('save-state').classList.remove('error');
  clearTimeout(saveTimer); saveTimer = setTimeout(() => persistDraft().catch(e => toast(e.message, true)), 500);
  $('char-count').textContent = `${$('prompt').value.length.toLocaleString()} / 10,000`;
  $('preview-format').textContent = `${$('ratio').value} · ${$('resolution').value}`;
  renderReferences(); renderGenerate();
}
async function persistDraft() {
  clearTimeout(saveTimer); if (!project) return;
  const id = project.id, draft = structuredClone(project.draft), revision = draftRevision;
  const save = saveQueue.catch(() => {}).then(() => api(projectUrl('', id), 'PATCH', { draft }));
  saveQueue = save;
  try { await save; if (project?.id === id && revision === draftRevision) { $('save-state').textContent = 'SAVED LOCALLY'; $('save-state').classList.remove('error'); } }
  catch (e) { $('save-state').textContent = 'NOT SAVED'; $('save-state').classList.add('error'); throw e; }
}
function loadDraft(draft) {
  project.draft = { ...structuredClone(draft), provider: draft.provider || 'modelark' };
  $('shot-title').value = draft.title; $('prompt').value = draft.prompt; $('shot-tags').value = draft.tags.join(', ');
  $('provider').value = project.draft.provider; renderModels(draft.model); renderDurations(draft.duration);
  $('ratio').value = draft.ratio; $('resolution').value = draft.resolution; $('audio').checked = draft.audio; $('seed').value = draft.seed;
  $('char-count').textContent = `${draft.prompt.length.toLocaleString()} / 10,000`;
  $('preview-format').textContent = `${draft.ratio} · ${draft.resolution}`;
  $('mentions').hidden = true; renderReferences(); renderGenerate(); renderEntityContext();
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
  $('projects').innerHTML = projects.length ? projects.map(p => `<button class="project-button ${p.id === project?.id ? 'active' : ''}" data-project="${p.id}" ${p.id === project?.id ? 'aria-current="true"' : ''}><span class="project-symbol">◇</span><span>${escape(p.name)}</span></button>`).join('') : '<p class="hint">Create a project to start collecting ideas.</p>';
  const assets = project?.assets || [];
  $('folders').innerHTML = Object.entries(folderNames).map(([key, name], i) => `<button class="folder-button ${folder === key ? 'active' : ''}" data-folder="${key}" aria-pressed="${folder === key}"><span class="folder-icon">${['▦', '▱', '✓', '⌑'][i]}</span>${name}<span class="count">${key === 'all' ? assets.filter(a => a.folder !== 'archived').length : assets.filter(a => a.folder === key).length}</span></button>`).join('');
  const tags = [...new Set([...assets, ...(project?.shots || [])].flatMap(a => a.tags))].sort();
  $('tag-list').innerHTML = tags.map(t => `<button class="tag ${activeTag === t ? 'active' : ''}" data-tag="${escape(t)}" aria-pressed="${activeTag === t}">#${escape(t)}</button>`).join('');
  $('tag-empty').hidden = Boolean(tags.length); $('clear-tag').hidden = !activeTag;
  $('export-project').disabled = !project; $('rename-project').hidden = !project;
  $('project-name').textContent = project?.name || 'Your next scene starts here.';
  $('project-crumb').textContent = project ? folderNames[folder].toUpperCase() : 'GETTING STARTED';
}
function renderAssets() {
  const query = $('search').value.toLowerCase().trim();
  $('asset-count').textContent = project?.assets.filter(a => a.folder !== 'archived').length || 0;
  $('shot-count').textContent = project?.shots.length || 0;
  $('assets-tab').classList.toggle('active', tab === 'assets'); $('shots-tab').classList.toggle('active', tab === 'shots');
  $('assets-tab').setAttribute('aria-pressed', tab === 'assets'); $('shots-tab').setAttribute('aria-pressed', tab === 'shots');
  $('search').placeholder = tab === 'assets' ? 'Search assets…' : 'Search shots…';
  $('search').setAttribute('aria-label', tab === 'assets' ? 'Search assets' : 'Search shots');
  const items = tab === 'assets' ? (project?.assets || []).filter(a => (folder === 'all' ? a.folder !== 'archived' : a.folder === folder) && (!activeTag || a.tags.includes(activeTag)) && `${a.name} ${a.tags.join(' ')}`.toLowerCase().includes(query)) : (project?.shots || []).filter(s => (!activeTag || s.tags.includes(activeTag)) && `${s.title} ${s.prompt} ${s.tags.join(' ')}`.toLowerCase().includes(query));
  if (!items.length) {
    const filtering = query || activeTag;
    $('asset-grid').innerHTML = `<div class="empty-library"><span class="empty-icon">${tab === 'shots' ? '≡' : '▱'}</span><div><strong>${filtering ? 'No matches' : tab === 'shots' ? 'Your shot list starts here' : folder === 'approved' ? 'Your approved assets belong here' : folder === 'archived' ? 'Nothing archived yet' : 'A home for every reference and take'}</strong><p>${filtering ? 'Try another search or clear the tag filter.' : tab === 'shots' ? 'Save a prompt to revisit its settings and references.' : folder === 'approved' ? 'Select an imported asset and move it to Approved.' : folder === 'archived' ? 'Archived assets stay available here and can be restored.' : 'Drop images, video or audio here, or use Import assets. Review, tag and approve as you go.'}</p></div></div>`;
    return;
  }
  $('asset-grid').innerHTML = items.map(item => tab === 'shots' ? `<button class="asset-card shot-card" data-shot="${item.id}"><div class="asset-card-body"><strong>${escape(item.title || 'Untitled shot')}</strong><p class="shot-snippet">${escape(item.prompt)}</p><p>${item.duration}s · ${escape(item.ratio)} · ${escape(item.resolution)}</p>${item.entitySnapshots?.length ? `<p>${item.entitySnapshots.map(e => '@' + escape(e.referenceId) + ' v' + e.version).join(' · ')}</p>` : ''}</div></button>` : `<button class="asset-card ${selected === item.id ? 'selected' : ''}" data-asset="${item.id}" aria-label="Select ${escape(item.name)}"><div class="asset-thumb">${item.mime.startsWith('image/') ? `<img loading="lazy" src="${assetUrl(item)}" alt="">` : item.mime.startsWith('video/') ? `<video src="${assetUrl(item)}#t=0.1" preload="metadata" muted></video>` : '<span class="media-icon">♫</span>'}<span class="badge">${item.folder === 'approved' ? '✓ APPROVED' : item.folder === 'archived' ? 'ARCHIVED' : 'INBOX'}</span></div><div class="asset-card-body"><strong>${escape(item.name)}</strong><p>${escape(item.tags.map(t => '#' + t).join('  ') || item.mime.split('/')[0].toUpperCase())}</p></div></button>`).join('');
}
function renderPreview() {
  const asset = project?.assets.find(a => a.id === selected);
  $('preview').classList.toggle('has-media', Boolean(asset));
  $('preview-label').textContent = asset ? asset.name : 'PREVIEW';
  if (!asset) {
    $('preview-content').innerHTML = `<div class="empty-preview"><div class="frame-mark"></div><h2>${project ? 'Make room for the next idea.' : 'From first idea to approved take.'}</h2><p>${project ? 'Bring in a reference, compose your shot,<br>and let the scene take shape.' : 'A project for your film. A place for your assets.<br>A prompt for what comes next.'}</p><button class="quiet" id="preview-start">${project ? '+ Import your first assets' : '+ Create your first project'}</button></div>`;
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
  $('asset-name').value = asset.name; $('asset-tags').value = asset.tags.join(', '); $('asset-folder').value = asset.folder;
  $('download-asset').href = assetUrl(asset) + '?download';
  $('use-reference').disabled = asset.folder !== 'approved' || !asset.mime.startsWith('image/');
  $('use-reference').title = 'Use an approved image in the prompt';
  $('reuse-prompt').hidden = !asset.generation;
  $('asset-details').textContent = `${(asset.size / 1024 / 1024).toFixed(2)} MB · ${asset.mime.split('/')[1].toUpperCase()} · ${new Date(asset.createdAt).toLocaleDateString()}${asset.folder !== 'approved' && asset.mime.startsWith('image/') ? ' · Approve this image to use it as a reference.' : ''}`;
}
function renderReferences() {
  $('references').innerHTML = (project?.draft.references || []).map((id, i) => { const a = project.assets.find(a => a.id === id); return `<span class="reference-chip">@image${i + 1} · ${escape(a?.name || 'Missing image')}${a?.folder !== 'approved' ? ' (not approved)' : ''}<button data-remove-ref="${id}" aria-label="Remove reference ${escape(a?.name || '')}">×</button></span>`; }).join('');
  $('reference-hint').textContent = chosenModel()?.references === 1 ? '@ Approved image → first frame' : '@ Mention an approved image';
}
function renderGenerate() {
  const ready = Boolean(project?.draft.prompt.trim());
  $('generate').disabled = !project || !ready || generating;
  $('generate').innerHTML = generating ? 'Submitting…' : !config.connected ? 'Connect a service <span>↗</span>' : !project ? 'Create a project first' : !ready ? 'Write a prompt to generate' : 'Generate video <span>↗</span>';
  $('save-shot').disabled = !ready;
  $('import-assets').disabled = !project; $('export-payload').disabled = !ready;
  for (const id of ['shot-title', 'prompt', 'shot-tags', 'provider', 'model', 'duration', 'resolution', 'ratio', 'audio', 'seed']) $(id).disabled = !project;
}
function renderJobs() {
  $('job-count').textContent = `${project?.jobs.length || 0} TAKES`;
  $('jobs').innerHTML = project?.jobs.length ? project.jobs.map(j => `<div class="job ${j.error ? 'error' : ''}"><strong>${escape(j.draft.title || 'Untitled take')}</strong><p><span class="job-status">${escape(j.status.replaceAll('_', ' '))}</span> · ${j.draft.duration}s · ${escape(j.draft.ratio)}</p>${j.draft.entitySnapshots?.length ? `<p>${j.draft.entitySnapshots.map(e => '@' + escape(e.referenceId) + ' v' + e.version).join(' · ')}</p>` : ''}${j.error ? `<p class="error-message">${escape(j.error)}</p>` : ''}${j.assetId ? `<button data-result="${j.assetId}">View take ↗</button>` : j.providerId && !['failed', 'cancelled', 'expired'].includes(j.status) ? `<button data-refresh="${j.id}">Refresh status</button>` : ''}</div>`).join('') : '<p class="hint">Generated takes arrive in Inbox for review.</p>';
}
function renderAll() { renderSidebar(); renderAssets(); renderPreview(); renderJobs(); renderGenerate(); renderEntityList(); renderEntityContext(); }
async function selectProject(id) {
  if (project) await persistDraft();
  project = await api(projectUrl('', id)); selected = null; activeTag = ''; folder = 'all'; $('search').value = '';
  localStorage.setItem('damage-project', id); loadDraft(project.draft); $('save-state').textContent = 'SAVED LOCALLY'; renderAll();
}
function openProjectDialog(rename = false) { editProject = rename; $('project-dialog-title').textContent = rename ? 'Rename project' : 'New project'; $('new-project-name').value = rename ? project.name : ''; $('project-dialog').showModal(); $('new-project-name').focus(); }
async function refreshProject(id = project?.id) {
  if (!id) return;
  const fresh = await api(projectUrl('', id));
  projects = projects.map(p => p.id === id ? fresh : p);
  if (project?.id === id) { const draft = project.draft; project = fresh; project.draft = draft; renderSidebar(); renderAssets(); renderJobs(); if (!$('mentions').hidden) updateMentions(); }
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
    toast(`${imported} asset${imported === 1 ? '' : 's'} imported to Inbox.`);
  } finally { if (project?.id === id) { folder = 'inbox'; tab = 'assets'; activeTag = ''; $('search').value = ''; } await refreshProject(id); renderPreview(); renderGenerate(); $('file-input').value = ''; }
}
function addReference(id, mention = false) {
  const asset = project.assets.find(a => a.id === id);
  if (!asset || asset.folder !== 'approved' || !asset.mime.startsWith('image/')) throw new Error('Choose an approved image.');
  if (!project.draft.references.includes(id)) {
    if (project.draft.references.length >= chosenModel().references) throw new Error(`This model supports ${chosenModel().references} image reference(s). Remove one first.`);
    project.draft.references.push(id);
  }
  if (mention) {
    const input = $('prompt'), end = input.selectionStart, before = input.value.slice(0, end), start = before.lastIndexOf('@');
    const text = `@image${project.draft.references.indexOf(id) + 1} `;
    input.setRangeText(text, start >= 0 ? start : end, end, 'end'); input.focus();
  }
  $('mentions').hidden = true; updateDraft(); toast('Image attached to this shot.');
}
function updateMentions() {
  const input = $('prompt'), before = input.value.slice(0, input.selectionStart), match = /(?:^|\s)@([^\n@\[\]()]{0,60})$/.exec(before);
  if (!match || !project) { $('mentions').hidden = true; return; }
  const assets = project.assets.filter(a => a.folder === 'approved' && a.mime.startsWith('image/') && a.name.toLowerCase().includes(match[1].toLowerCase()));
  $('mentions').innerHTML = assets.length ? assets.map(a => `<button data-mention="${a.id}">▧ ${escape(a.name)}</button>`).join('') : '<p>No approved images match. Import an image and approve it first.</p>';
  $('mentions').hidden = false;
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

function renderEntityContext() {
  const refs = project?.draft.entityRefs || [];
  $('entity-context').hidden = !refs.length;
  $('entity-context').innerHTML = refs.map(ref => {
    const entity = entityItems.find(e => e.id === ref.id);
    const version = entity?.versions.find(v => v.version === ref.version) || project?.draft.entitySnapshots?.find(v => v.id === ref.id && v.version === ref.version);
    return `<div class="entity-pinned"><strong>@${escape(version?.referenceId || 'missing')} <span class="meta">v${ref.version}</span></strong><button class="text-button" data-remove-entity="${escape(ref.id)}">Remove</button><p>${escape(version?.snippet || 'Entity version unavailable')}</p></div>`;
  }).join('');
}
function renderEntityList() {
  const filter = $('entity-filter').value;
  const items = entityItems.filter(e => filter === 'general' ? e.scope === 'general' : filter === 'project' ? e.projectId === project?.id : e.scope === 'general' || e.projectId === project?.id);
  $('entity-list').innerHTML = items.length ? items.map(e => `<button class="project-button ${e.id === editingEntity ? 'active' : ''}" data-entity="${e.id}"><span><strong>@${escape(e.referenceId)}</strong><small>${escape(e.name)} · v${e.version} · ${e.scope === 'general' ? 'General' : 'Project'}</small></span></button>`).join('') : '<p class="hint">Create an entity to keep its description consistent across shots.</p>';
}
function loadEntity(id, versionNumber) {
  const entity = entityItems.find(e => e.id === id);
  editingEntity = entity?.id || null; viewingEntityVersion = versionNumber || entity?.version || null;
  const version = entity?.versions.find(v => v.version === viewingEntityVersion);
  $('entity-name').value = version?.name || ''; $('entity-snippet').value = version?.snippet || '';
  $('entity-reference-id').value = version?.referenceId || ''; $('entity-scope').value = version?.scope || (project ? 'project' : 'general');
  $('entity-version').innerHTML = entity ? [...entity.versions].reverse().map(v => `<option value="${v.version}">Version ${v.version}${v.version === entity.version ? ' · Latest' : ''}</option>`).join('') : '<option>No saved versions</option>';
  if (version) $('entity-version').value = version.version;
  $('entity-version-info').textContent = version ? `Saved ${new Date(version.createdAt).toLocaleString()}.` : 'Save your first version to begin history.';
  $('entity-save-state').textContent = version ? `VERSION ${version.version}` : 'NEW ENTITY';
  $('use-entity').disabled = !entity || !project;
  renderEntityList();
}
async function start() {
  const initialConfig = await api('/api/config'); projects = await api('/api/projects'); entityItems = await api('/api/entities');
  applyConnectionState(initialConfig);
  const savedId = localStorage.getItem('damage-project') || localStorage.getItem('video-prompting-project');
  if (projects.length) await selectProject(projects.some(p => p.id === savedId) ? savedId : projects[0].id); else renderAll();
  function showManagement(mode) {
    $('asset-management').hidden = mode !== 'assets'; $('entity-management').hidden = mode !== 'entities';
    for (const type of ['assets', 'entities']) { $('manage-' + type).classList.toggle('active', type === mode); $('manage-' + type).setAttribute('aria-pressed', type === mode); }
    if (mode === 'entities') renderEntityList();
  }
  $('manage-assets').onclick = () => showManagement('assets'); $('manage-entities').onclick = () => showManagement('entities');
  $('new-entity').onclick = () => loadEntity(null);
  $('entity-filter').onchange = renderEntityList;
  $('entity-list').onclick = e => { const button = e.target.closest('[data-entity]'); if (button) loadEntity(button.dataset.entity); };
  $('entity-version').onchange = () => loadEntity(editingEntity, Number($('entity-version').value));
  for (const id of ['entity-name', 'entity-snippet', 'entity-reference-id', 'entity-scope']) $(id).oninput = () => { $('entity-save-state').textContent = 'UNSAVED CHANGES'; $('use-entity').disabled = true; };
  $('save-entity').onclick = safe(async () => {
    $('save-entity').disabled = true;
    try {
      const entity = await api('/api/entities' + (editingEntity ? '/' + editingEntity : ''), 'POST', { name: $('entity-name').value, referenceId: $('entity-reference-id').value, snippet: $('entity-snippet').value, scope: $('entity-scope').value, projectId: project?.id });
      entityItems = await api('/api/entities'); loadEntity(entity.id); renderEntityContext(); toast(`Entity saved as version ${entity.version}.`);
    } finally { $('save-entity').disabled = false; }
  });
  $('use-entity').onclick = safe(() => {
    const entity = entityItems.find(e => e.id === editingEntity), version = entity?.versions.find(v => v.version === viewingEntityVersion);
    if (!project || !version) throw new Error('Save the entity and choose a project first.');
    if (version.scope === 'project' && version.projectId !== project.id) throw new Error('This entity version belongs to another project.');
    project.draft.entityRefs = (project.draft.entityRefs || []).filter(r => r.id !== entity.id);
    project.draft.entityRefs.push({ id: entity.id, version: version.version });
    if (!new RegExp(`@${version.referenceId}\\b`).test($('prompt').value)) $('prompt').value += ($('prompt').value ? ' ' : '') + '@' + version.referenceId;
    updateDraft(); toast(`Pinned @${version.referenceId} version ${version.version}.`);
  });
  $('entity-context').onclick = e => {
    const button = e.target.closest('[data-remove-entity]'); if (!button || !project) return;
    const ref = project.draft.entityRefs.find(r => r.id === button.dataset.removeEntity);
    const version = entityItems.find(e => e.id === ref.id)?.versions.find(v => v.version === ref.version);
    if (version) $('prompt').value = $('prompt').value.replaceAll('@' + version.referenceId, version.referenceId);
    project.draft.entityRefs = project.draft.entityRefs.filter(r => r.id !== ref.id); updateDraft();
  };
  loadEntity(null);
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
    if (editProject) { await persistDraft(); project = await api(projectUrl(), 'PATCH', { name }); projects = await api('/api/projects'); renderAll(); }
    else { const created = await api('/api/projects', 'POST', { name }); projects = await api('/api/projects'); await selectProject(created.id); }
    $('project-dialog').close(); toast(editProject ? 'Project renamed.' : 'Project created. Start with a reference or a prompt.');
  });
  $('projects').onclick = safe(async e => { const button = e.target.closest('[data-project]'); if (button) await selectProject(button.dataset.project); });
  $('folders').onclick = e => { const button = e.target.closest('[data-folder]'); if (button) { folder = button.dataset.folder; tab = 'assets'; renderSidebar(); renderAssets(); } };
  $('tag-list').onclick = e => { const button = e.target.closest('[data-tag]'); if (button) { activeTag = activeTag === button.dataset.tag ? '' : button.dataset.tag; renderSidebar(); renderAssets(); } };
  $('clear-tag').onclick = () => { activeTag = ''; renderSidebar(); renderAssets(); };
  $('assets-tab').onclick = () => { tab = 'assets'; renderAssets(); }; $('shots-tab').onclick = () => { tab = 'shots'; renderAssets(); }; $('search').oninput = renderAssets;
  $('asset-grid').onclick = safe(async e => {
    const asset = e.target.closest('[data-asset]'), shot = e.target.closest('[data-shot]');
    if (asset) { selected = asset.dataset.asset; renderAssets(); renderPreview(); }
    if (shot) { const draft = project.shots.find(s => s.id === shot.dataset.shot); loadDraft(draft); updateDraft(); toast('Shot loaded into the composer.'); }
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
  $('open-library').onclick = safe(async () => { $('library-preview').innerHTML = ''; $('library-dialog').showModal(); await loadLibrary(); });
  $('refresh-library').onclick = safe(loadLibrary);
  $('library-grid').onclick = e => {
    const button = e.target.closest('[data-library]'); if (!button) return;
    const asset = libraryAssets.find(a => a.id === button.dataset.library);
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
  for (const id of ['shot-title', 'prompt', 'shot-tags', 'seed']) $(id).oninput = () => { updateDraft(); if (id === 'prompt') updateMentions(); };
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
  $('prompt').onkeydown = e => { if (e.key === 'Escape') $('mentions').hidden = true; if (e.key === 'ArrowDown' && !$('mentions').hidden) { e.preventDefault(); $('mentions').querySelector('button')?.focus(); } };
  $('mentions').onmousedown = e => e.preventDefault(); $('mentions').onclick = safe(e => { const button = e.target.closest('[data-mention]'); if (button) addReference(button.dataset.mention, true); });
  $('references').onclick = e => {
    const button = e.target.closest('[data-remove-ref]'); if (!button) return;
    const id = button.dataset.removeRef, removed = project.draft.references.indexOf(id) + 1;
    const name = project.assets.find(a => a.id === id)?.name || 'the image';
    project.draft.references = project.draft.references.filter(r => r !== id);
    $('prompt').value = $('prompt').value.replace(/@image(\d+)\b/gi, (all, n) => Number(n) === removed ? name : Number(n) > removed ? `@image${Number(n) - 1}` : all).replace(/@\[([^\]]+)\]\(([a-f0-9-]+)\)/g, (all, label, ref) => ref === id ? label : all);
    updateDraft();
  };
  $('save-shot').onclick = safe(async () => { await persistDraft(); await api(projectUrl('/shots'), 'POST', readDraft()); await refreshProject(); tab = 'shots'; $('search').value = ''; activeTag = ''; renderSidebar(); renderAssets(); toast('Shot saved with its prompt, tags and settings.'); });
  $('generate').onclick = safe(async () => {
    if (!config.connected) return $('connection-dialog').showModal();
    generating = true; renderGenerate();
    try { await persistDraft(); const id = project.id; const job = await api(projectUrl('/jobs', id), 'POST', readDraft()); await refreshProject(id); toast(job.error || 'Generation submitted. The take will arrive in Inbox.', Boolean(job.error)); }
    finally { generating = false; renderGenerate(); }
  });
  $('save-asset').onclick = safe(async () => { const asset = await api(projectUrl(`/assets/${selected}`), 'PATCH', { name: $('asset-name').value, tags: tagsFrom($('asset-tags').value), folder: $('asset-folder').value }); folder = asset.folder; activeTag = ''; $('search').value = ''; await refreshProject(); renderPreview(); renderReferences(); toast(`Asset saved to ${folderNames[asset.folder]}.`); });
  $('close-asset').onclick = () => { selected = null; renderAssets(); renderPreview(); };
  $('use-reference').onclick = safe(() => addReference(selected));
  $('reuse-prompt').onclick = () => { const asset = project.assets.find(a => a.id === selected); loadDraft(asset.generation); updateDraft(); toast('Generation prompt loaded.'); };
  $('export-project').onclick = safe(async () => { await persistDraft(); downloadJSON(await api(projectUrl()), `${project.name}.json`); });
  $('export-payload').onclick = safe(async () => { const payload = await api(projectUrl('/payload'), 'POST', readDraft()); downloadJSON(payload, 'model-request.json'); toast('Model request exported, including attached image data.'); });
  $('jobs').onclick = safe(async e => { const result = e.target.closest('[data-result]'), refresh = e.target.closest('[data-refresh]'); if (result) { selected = result.dataset.result; folder = 'inbox'; tab = 'assets'; renderAll(); } if (refresh) { refresh.disabled = true; try { await refreshJob(refresh.dataset.refresh); } finally { refresh.disabled = false; } } });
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
