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
  return { title: $('shot-title').value, prompt: $('prompt').value, tags: tagsFrom($('shot-tags').value), references: [...(project?.draft.references || [])], entityRefs: [...(project?.draft.entityRefs || [])], referenceRoles: structuredClone(project?.draft.referenceRoles || []), sections: structuredClone(project?.draft.sections || []), provider: $('provider').value, model: $('model').value, duration: Number($('duration').value), ratio: $('ratio').value, resolution: $('resolution').value, audio: $('audio').checked, seed: Number($('seed').value) };
}
function updateDraft() {
  if (!project) return;
  project.draft = readDraft();
  draftRevision++;
  $('save-state').textContent = 'SAVING…'; $('save-state').classList.remove('error');
  clearTimeout(saveTimer); saveTimer = setTimeout(() => persistDraft().catch(e => toast(e.message, true)), 500);
  $('char-count').textContent = `${$('prompt').value.length.toLocaleString()} / 10,000`;
  $('preview-format').textContent = `${$('ratio').value} · ${$('resolution').value}`;
  renderReferences(); renderGenerate();
}
async function persistDraft() {
  clearTimeout(saveTimer); if (!project) return;
  const id = project.id, draft = structuredClone(project.draft), revision = draftRevision;
  try { sessionStorage.setItem('damage-window-draft:' + id, JSON.stringify(draft)); $('save-state').textContent = 'WINDOW DRAFT'; $('save-state').classList.remove('error'); }
  catch (e) { $('save-state').textContent = 'NOT SAVED'; $('save-state').classList.add('error'); throw e; }
}
function loadDraft(draft) {
  project.draft = { ...structuredClone(draft), provider: draft.provider || 'modelark' };
  project.draft.referenceRoles ||= (draft.entitySnapshots || []).map(v => ({ ...v, entityId: v.id, assetIds: v.assetIds || [] }));
  project.draft.sections ||= [];
  renderSections();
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
  $('asset-grid').innerHTML = items.map(item => tab === 'shots' ? `<button class="asset-card shot-card" data-shot="${item.id}"><div class="asset-card-body"><strong>${escape(item.title || 'Untitled shot')}</strong><p class="shot-snippet">${escape(item.prompt)}</p><p>${item.duration}s · ${escape(item.ratio)} · ${escape(item.resolution)}</p>${item.entitySnapshots?.length ? `<p>${item.entitySnapshots.map(e => '@' + escape(e.referenceId) + ' v' + e.version).join(' · ')}</p>` : ''}</div></button>` : `<button class="asset-card ${selected === item.id ? 'selected' : ''}" data-asset="${item.id}" draggable="${item.folder === 'approved'}" aria-label="Select ${escape(item.name)}"><div class="asset-thumb">${item.mime.startsWith('image/') ? `<img loading="lazy" src="${assetUrl(item)}" alt="">` : item.mime.startsWith('video/') ? `<video src="${assetUrl(item)}#t=0.1" preload="metadata" muted></video>` : '<span class="media-icon">♫</span>'}<span class="badge">${item.folder === 'approved' ? '✓ APPROVED' : item.folder === 'archived' ? 'ARCHIVED' : 'INBOX'}</span></div><div class="asset-card-body"><strong>${escape(item.name)}</strong><p>${escape(item.tags.map(t => '#' + t).join('  ') || item.mime.split('/')[0].toUpperCase())}</p></div></button>`).join('');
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
  const ready = Boolean(project && (project.draft.prompt.trim() || project.draft.sections?.some(s => s.text.trim()) || project.draft.referenceRoles?.some(r => r.snippet.trim())));
  $('generate').disabled = !project || !ready || generating;
  $('generate').innerHTML = generating ? 'Submitting…' : !config.connected ? 'Connect a service <span>↗</span>' : !project ? 'Create a project first' : !ready ? 'Write a prompt to generate' : 'Generate video <span>↗</span>';
  $('save-shot').disabled = !ready;
  $('import-assets').disabled = !project; $('export-payload').disabled = !ready;
  for (const id of ['shot-title', 'prompt', 'shot-tags', 'provider', 'model', 'duration', 'resolution', 'ratio', 'audio', 'seed']) $(id).disabled = !project;
}
function renderJobs() {
  const jobs = project?.jobs || [];
  const reviewed = JSON.parse(localStorage.getItem('damage-reviewed:' + project?.id) || '{}');
  $('generation-indicators').innerHTML = `${generating || jobs.some(j => ['queued', 'running', 'submitting'].includes(j.status)) ? '<i class="generation-spinner" title="Running"></i>' : ''}${jobs.some(j => ['succeeded', 'completed'].includes(j.status) && reviewed[j.id] !== j.status) ? '<i class="review-dot success" title="Completed takes to review"></i>' : ''}${jobs.some(j => ['failed', 'cancelled', 'expired', 'submission_unknown'].includes(j.status) && reviewed[j.id] !== j.status) ? '<i class="review-dot failure" title="Errors to review"></i>' : ''}`;
  $('job-count').textContent = `${project?.jobs.length || 0} TAKES`;
  $('jobs').innerHTML = project?.jobs.length ? project.jobs.map(j => `<div class="job ${j.error ? 'error' : ''}"><strong>${escape(j.draft.title || 'Untitled take')}</strong><p><span class="job-status">${escape(j.status.replaceAll('_', ' '))}</span> · ${j.draft.duration}s · ${escape(j.draft.ratio)}</p>${j.draft.entitySnapshots?.length ? `<p>${j.draft.entitySnapshots.map(e => '@' + escape(e.referenceId) + ' v' + e.version).join(' · ')}</p>` : ''}${!['queued', 'running', 'submitting'].includes(j.status) && reviewed[j.id] !== j.status ? `<button data-review="${j.id}">Mark reviewed</button>` : ''}${j.error ? `<p class="error-message">${escape(j.error)}</p>` : ''}${j.assetId ? `<button data-result="${j.assetId}">View take ↗</button>` : j.providerId && !['failed', 'cancelled', 'expired'].includes(j.status) ? `<button data-refresh="${j.id}">Refresh status</button>` : ''}</div>`).join('') : '<p class="hint">Generated takes arrive in Inbox for review.</p>';
}
function renderAll() { renderSidebar(); renderAssets(); renderPreview(); renderJobs(); renderGenerate(); renderEntityList(); renderEntityContext(); }
async function selectProject(id) {
  if (project) await persistDraft();
  project = await api(projectUrl('', id)); selected = null; activeTag = ''; folder = 'all'; $('search').value = '';
  localStorage.setItem('damage-project', id); loadDraft(JSON.parse(sessionStorage.getItem('damage-window-draft:' + id) || 'null') || project.draft); $('save-state').textContent = 'WINDOW DRAFT'; renderAll();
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
  const entities = [...new Set([...(project.draft.referenceRoles || []).map(r => r.referenceId), ...availableEntities().map(e => e.referenceId)])].filter(id => id.includes(match[1].toLowerCase()));
  $('mentions').innerHTML = entities.map(id => `<button data-entity-mention="${escape(id)}">@${escape(id)}</button>`).join('') + (assets.length ? assets.map(a => `<button data-mention="${a.id}">▧ ${escape(a.name)}</button>`).join('') : entities.length ? '' : '<p>No matching references. Define entities in Reference Roles.</p>');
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

function availableEntities() { return entityItems.filter(e => e.scope === 'general' || e.projectId === project?.id); }
function addRole(referenceId, versionNumber) {
  if (!project) return;
  referenceId = referenceId.replace(/^@/, '').trim().toLowerCase();
  if (!/^[a-z][a-z0-9_-]{0,47}$/.test(referenceId) || /^image\d+$/.test(referenceId)) throw new Error('Use an entity ID such as @runner.');
  const entity = availableEntities().find(e => e.referenceId === referenceId);
  const version = entity?.versions.find(v => v.version === (versionNumber || entity.lastUsedVersion || entity.version));
  const role = version ? { ...structuredClone(version), entityId: entity.id, assetIds: version.assetIds || [] } : { referenceId, name: referenceId, snippet: '', scope: 'project', assetIds: [] };
  if (role.assetIds.some(id => !project.assets.some(a => a.id === id && a.folder === 'approved'))) throw new Error('This version references assets outside this project.');
  for (const id of role.assetIds) addReference(id);
  const roles = project.draft.referenceRoles ||= [];
  const existing = roles.findIndex(r => r.referenceId === referenceId);
  if (existing < 0) roles.push(role); else if (versionNumber) roles[existing] = role;
  renderEntityContext(); updateDraft(); $('role-id').value = ''; $('role-options').innerHTML = '';
}
function renderEntityContext() {
  $('entity-context').hidden = false;
  $('entity-context').innerHTML = (project?.draft.referenceRoles || []).map((r, i) => {
    const entity = entityItems.find(e => e.id === r.entityId);
    const base = entity?.versions.find(v => v.version === r.version);
    const dirty = !base || ['snippet', 'name', 'scope'].some(k => base[k] !== r[k]) || JSON.stringify(base.assetIds || []) !== JSON.stringify(r.assetIds);
    return `<article class="role-card" data-role="${i}"><div class="panel-heading"><strong>@${escape(r.referenceId)}</strong><span class="meta">${dirty ? 'DRAFT · saved when used' : 'v' + r.version}</span><button data-role-action="clear">Clear</button><button data-role-action="remove">×</button></div><div class="row"><label>Name<input data-role-field="name" maxlength="100" value="${escape(r.name)}"></label><label>Scope<select data-role-field="scope"><option value="project" ${r.scope === 'project' ? 'selected' : ''}>This project</option><option value="general" ${r.scope === 'general' ? 'selected' : ''}>General use</option></select></label></div><textarea data-role-field="snippet" maxlength="5000" rows="4" placeholder="Define this entity. Drop approved images here…">${escape(r.snippet)}</textarea>${entity ? `<div class="row"><select data-role-history aria-label="History for ${escape(r.referenceId)}"><option value="">History…</option>${[...entity.versions].reverse().map(v => `<option value="${v.version}">Version ${v.version}</option>`).join('')}</select><button data-role-action="favorite">${entity.favorite ? '★' : '☆'} Favorite</button></div>` : ''}</article>`;
  }).join('');
}
function renderSections() {
  $('prompt-sections').innerHTML = (project?.draft.sections || []).map((s, i) => `<section class="prompt-section" data-section="${i}"><div class="panel-heading"><input data-section-title value="${escape(s.title)}" maxlength="80" aria-label="Section title"><button data-remove-section>×</button></div><textarea data-section-text rows="3" maxlength="10000" placeholder="Type @ to reference an entity…">${escape(s.text)}</textarea><div class="section-mentions" hidden></div></section>`).join('');
}
function renderEntityList() {
  const filter = $('entity-filter').value;
  const items = availableEntities().filter(e => filter === 'general' ? e.scope === 'general' : filter === 'project' ? e.projectId === project?.id : filter === 'favorites' ? e.favorite : true);
  $('entity-list').innerHTML = items.map(e => `<button class="project-button" data-entity="${e.id}"><span><strong>${e.favorite ? '★ ' : ''}@${escape(e.referenceId)}</strong><small>${escape(e.name)} · v${e.lastUsedVersion || e.version}</small></span></button>`).join('') || '<p class="hint">Define entities in Reference Roles. They enter the library when used.</p>';
}
function loadEntity(id, versionNumber) {
  const entity = entityItems.find(e => e.id === id);
  editingEntity = entity?.id || null; viewingEntityVersion = versionNumber || entity?.lastUsedVersion || entity?.version;
  const version = entity?.versions.find(v => v.version === viewingEntityVersion);
  $('entity-detail-title').textContent = version ? '@' + version.referenceId : 'Select an entity';
  $('entity-detail-snippet').textContent = version?.snippet || '';
  $('entity-version').innerHTML = entity ? [...entity.versions].reverse().map(v => `<option value="${v.version}">Version ${v.version}</option>`).join('') : '';
  if (version) $('entity-version').value = version.version;
  $('entity-version-info').textContent = version ? `${version.scope === 'general' ? 'General use' : 'Project'} · Recorded ${new Date(version.createdAt).toLocaleString()}` : '';
  $('use-entity').disabled = !entity || !project; $('favorite-entity').disabled = !entity;
  $('favorite-entity').textContent = entity?.favorite ? '★ Favorite' : '☆ Favorite'; renderEntityList();
}
async function toggleFavorite(id) {
  const entity = entityItems.find(e => e.id === id);
  await api('/api/entities/' + id, 'PATCH', { favorite: !entity.favorite });
  entityItems = await api('/api/entities'); renderEntityList(); renderEntityContext(); loadEntity(editingEntity, viewingEntityVersion);
}
async function start() {
  const initialConfig = await api('/api/config'); projects = await api('/api/projects'); entityItems = await api('/api/entities');
  applyConnectionState(initialConfig);
  const savedId = localStorage.getItem('damage-project') || localStorage.getItem('video-prompting-project');
  if (projects.length) await selectProject(projects.some(p => p.id === savedId) ? savedId : projects[0].id); else renderAll();
  function showManagement(mode) {
    for (const type of ['assets', 'entities', 'generations']) { $(type === 'assets' ? 'asset-management' : type === 'entities' ? 'entity-management' : 'generation-management').hidden = mode !== type; $('manage-' + type).classList.toggle('active', type === mode); $('manage-' + type).setAttribute('aria-pressed', type === mode); }
    renderEntityList();
  }
  for (const type of ['assets', 'entities', 'generations']) $('manage-' + type).onclick = () => showManagement(type);
  $('new-entity').onclick = () => { $('role-id').focus(); $('role-id').scrollIntoView({ block: 'center' }); };
  $('entity-filter').onchange = renderEntityList;
  $('entity-list').onclick = e => { const button = e.target.closest('[data-entity]'); if (button) loadEntity(button.dataset.entity); };
  $('entity-version').onchange = () => loadEntity(editingEntity, Number($('entity-version').value));
  $('use-entity').onclick = safe(() => { const e = entityItems.find(e => e.id === editingEntity); addRole(e.referenceId, viewingEntityVersion); $('role-id').scrollIntoView({ block: 'center' }); });
  $('favorite-entity').onclick = safe(() => toggleFavorite(editingEntity));
  $('role-id').onfocus = safe(async () => { entityItems = await api('/api/entities'); renderEntityList(); });
  $('role-id').oninput = () => {
    const query = $('role-id').value.replace(/^@/, '').toLowerCase();
    const items = availableEntities().filter(e => e.referenceId.includes(query));
    $('role-options').innerHTML = items.map(e => `<button data-role-pick="${escape(e.referenceId)}">${e.favorite ? '★ ' : ''}@${escape(e.referenceId)} · latest use v${e.lastUsedVersion || e.version}</button>`).join('') + (/^[a-z][a-z0-9_-]{0,47}$/.test(query) && !items.some(e => e.referenceId === query) ? `<button data-role-pick="${escape(query)}">+ Define @${escape(query)}</button>` : '');
  };
  $('role-id').onkeydown = safe(e => { if (e.key === 'Enter') { e.preventDefault(); addRole($('role-id').value); } });
  $('role-options').onclick = safe(e => { const b = e.target.closest('[data-role-pick]'); if (b) addRole(b.dataset.rolePick); });
  $('entity-context').oninput = e => { const card = e.target.closest('[data-role]'); if (!card || !e.target.dataset.roleField) return; project.draft.referenceRoles[card.dataset.role][e.target.dataset.roleField] = e.target.value; card.querySelector('.meta').textContent = 'DRAFT · saved when used'; updateDraft(); };
  $('entity-context').onchange = safe(e => { const card = e.target.closest('[data-role]'); if (card && e.target.hasAttribute('data-role-history') && e.target.value) addRole(project.draft.referenceRoles[card.dataset.role].referenceId, Number(e.target.value)); });
  $('entity-context').onclick = safe(e => { const b = e.target.closest('[data-role-action]'); if (!b) return; const i = Number(b.closest('[data-role]').dataset.role), r = project.draft.referenceRoles[i]; if (b.dataset.roleAction === 'favorite') return toggleFavorite(r.entityId); if (b.dataset.roleAction === 'clear') { r.snippet = ''; r.assetIds = []; } else { project.draft.referenceRoles.splice(i, 1); project.draft.entityRefs = (project.draft.entityRefs || []).filter(ref => ref.id !== r.entityId); project.draft.entitySnapshots = (project.draft.entitySnapshots || []).filter(ref => ref.id !== r.entityId); } renderEntityContext(); updateDraft(); });
  $('asset-grid').ondragstart = e => { const card = e.target.closest('[data-asset]'); if (card?.draggable) e.dataTransfer.setData('application/x-damage-asset', card.dataset.asset); };
  $('entity-context').ondragover = e => { if (Array.from(e.dataTransfer.types).includes('application/x-damage-asset')) e.preventDefault(); };
  $('entity-context').ondrop = safe(e => { const card = e.target.closest('[data-role]'), id = e.dataTransfer.getData('application/x-damage-asset'); if (!card || !id) return; e.preventDefault(); const i = Number(card.dataset.role); addReference(id); const r = project.draft.referenceRoles[i], a = project.assets.find(a => a.id === id); if (!r.assetIds.includes(id)) r.assetIds.push(id); r.snippet += (r.snippet ? ' ' : '') + `@[${a.name}](${id})`; renderEntityContext(); updateDraft(); });
  function addSection(title) { if (!project || !title?.trim()) return; project.draft.sections.push({ id: crypto.randomUUID(), title: title.trim(), text: '' }); renderSections(); updateDraft(); }
  $('add-camera').onclick = () => addSection('CAMERA AND TIMELINE'); $('add-sound').onclick = () => addSection('SOUND'); $('add-section').onclick = () => addSection('CUSTOM SECTION');
  $('prompt-sections').oninput = e => {
    const box = e.target.closest('[data-section]'); if (!box) return; const section = project.draft.sections[box.dataset.section];
    if (e.target.hasAttribute('data-section-title')) section.title = e.target.value; else if (e.target.hasAttribute('data-section-text')) { section.text = e.target.value; const match = /@([a-z0-9_-]*)$/.exec(e.target.value.slice(0, e.target.selectionStart)); const menu = box.querySelector('.section-mentions'); menu.hidden = !match; menu.innerHTML = match ? [...new Set([...(project.draft.referenceRoles || []).map(r => r.referenceId), ...availableEntities().map(r => r.referenceId)])].filter(id => id.startsWith(match[1])).map(id => `<button data-section-mention="${escape(id)}">@${escape(id)}</button>`).join('') : ''; }
    updateDraft();
  };
  $('prompt-sections').onclick = safe(e => { const box = e.target.closest('[data-section]'); if (!box) return; if (e.target.closest('[data-remove-section]')) { project.draft.sections.splice(Number(box.dataset.section), 1); renderSections(); updateDraft(); } const b = e.target.closest('[data-section-mention]'); if (b) { const input = box.querySelector('textarea'), end = input.selectionStart, start = input.value.slice(0, end).lastIndexOf('@'); input.setRangeText('@' + b.dataset.sectionMention + ' ', start, end, 'end'); project.draft.sections[box.dataset.section].text = input.value; addRole(b.dataset.sectionMention); box.querySelector('.section-mentions').hidden = true; input.focus(); updateDraft(); } });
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
    if (editProject) { await persistDraft(); const draft = project.draft; project = await api(projectUrl(), 'PATCH', { name }); project.draft = draft; projects = await api('/api/projects'); renderAll(); }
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
  $('mentions').onmousedown = e => e.preventDefault(); $('mentions').onclick = safe(e => { const button = e.target.closest('[data-mention]'); if (button) addReference(button.dataset.mention, true); const entity = e.target.closest('[data-entity-mention]'); if (entity) { const input = $('prompt'), end = input.selectionStart, start = input.value.slice(0, end).lastIndexOf('@'); input.setRangeText('@' + entity.dataset.entityMention + ' ', start, end, 'end'); addRole(entity.dataset.entityMention); $('mentions').hidden = true; input.focus(); updateDraft(); } });
  $('references').onclick = e => {
    const button = e.target.closest('[data-remove-ref]'); if (!button) return;
    const id = button.dataset.removeRef, removed = project.draft.references.indexOf(id) + 1;
    const name = project.assets.find(a => a.id === id)?.name || 'the image';
    project.draft.references = project.draft.references.filter(r => r !== id);
    $('prompt').value = $('prompt').value.replace(/@image(\d+)\b/gi, (all, n) => Number(n) === removed ? name : Number(n) > removed ? `@image${Number(n) - 1}` : all).replace(/@\[([^\]]+)\]\(([a-f0-9-]+)\)/g, (all, label, ref) => ref === id ? label : all);
    for (const role of project.draft.referenceRoles || []) { role.assetIds = role.assetIds.filter(ref => ref !== id); role.snippet = role.snippet.replace(/@\[([^\]]+)\]\(([a-f0-9-]+)\)/g, (all, label, ref) => ref === id ? label : all); }
    renderEntityContext(); updateDraft();
  };
  $('save-shot').onclick = safe(async () => {
    await persistDraft(); const id = project.id, revision = draftRevision;
    const saved = await api(projectUrl('/shots', id), 'POST', readDraft()); entityItems = await api('/api/entities');
    if (project?.id === id && draftRevision === revision) { loadDraft(saved.draft); await persistDraft(); }
    await refreshProject(id); tab = 'shots'; $('search').value = ''; activeTag = ''; renderSidebar(); renderAssets(); renderEntityList(); toast('Shot saved with its prompt, tags and settings.');
  });
  $('generate').onclick = safe(async () => {
    if (!config.connected) return $('connection-dialog').showModal();
    generating = true; renderGenerate(); renderJobs();
    try { await persistDraft(); const id = project.id, revision = draftRevision; const job = await api(projectUrl('/jobs', id), 'POST', readDraft()); entityItems = await api('/api/entities'); if (project.id === id && draftRevision === revision) { loadDraft(job.draft); await persistDraft(); } await refreshProject(id); toast(job.error || 'Generation submitted. The take will arrive in Inbox.', Boolean(job.error)); }
    finally { generating = false; renderGenerate(); renderJobs(); }
  });
  $('save-asset').onclick = safe(async () => { const asset = await api(projectUrl(`/assets/${selected}`), 'PATCH', { name: $('asset-name').value, tags: tagsFrom($('asset-tags').value), folder: $('asset-folder').value }); folder = asset.folder; activeTag = ''; $('search').value = ''; await refreshProject(); renderPreview(); renderReferences(); toast(`Asset saved to ${folderNames[asset.folder]}.`); });
  $('close-asset').onclick = () => { selected = null; renderAssets(); renderPreview(); };
  $('use-reference').onclick = safe(() => addReference(selected));
  $('reuse-prompt').onclick = () => { const asset = project.assets.find(a => a.id === selected); loadDraft(asset.generation); updateDraft(); toast('Generation prompt loaded.'); };
  $('export-project').onclick = safe(async () => { await persistDraft(); downloadJSON({ ...await api(projectUrl()), draft: structuredClone(project.draft) }, `${project.name}.json`); });
  $('export-payload').onclick = safe(async () => { const payload = await api(projectUrl('/payload'), 'POST', readDraft()); downloadJSON(payload, 'model-request.json'); toast('Model request exported, including attached image data.'); });
  $('jobs').onclick = safe(async e => { const review = e.target.closest('[data-review]'); if (review) { const reviewed = JSON.parse(localStorage.getItem('damage-reviewed:' + project.id) || '{}'); reviewed[review.dataset.review] = project.jobs.find(j => j.id === review.dataset.review).status; localStorage.setItem('damage-reviewed:' + project.id, JSON.stringify(reviewed)); renderJobs(); } const result = e.target.closest('[data-result]'), refresh = e.target.closest('[data-refresh]'); if (result) { selected = result.dataset.result; folder = 'inbox'; tab = 'assets'; renderAll(); } if (refresh) { refresh.disabled = true; try { await refreshJob(refresh.dataset.refresh); } finally { refresh.disabled = false; } } });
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
