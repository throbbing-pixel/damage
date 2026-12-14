const $ = id => document.getElementById(id);
const fields = ['title','tags','finding','narration'];
const held = s => s.kind === 'decision' && !s.resolvedAt;
const label = v => [
  v.board ? 'Leaderboard' : v.checklist ? 'Checklist' : v.mode === 'generations' ? 'Take · ' + v.tab : v.mode,
  v.prompt, v.seed >= 0 && v.seed != null ? 'Seed ' + v.seed : '',
  v.board?.summary, v.board ? v.board.allActive ? 'All active' : 'Current prompt' : ''
].filter(Boolean).join(' · ');

export function stopLog(project, stops) {
  return ['# ' + project + ' — Recording stops', ...stops.map((s,i) => [
    '## ' + (i+1) + ' · ' + s.title, s.createdAt + ' · ' + s.kind + (held(s) ? ' · ON HOLD' : '') +
      (s.resolvedAt ? ' · Released ' + s.resolvedAt : '') + (s.recorded ? ' · Recorded' : ''),
    s.tags, label(s.view), s.finding, s.narration && 'Talking point — ' + s.narration,
    s.view.evidence, s.view.board?.results, 'Stop ' + s.id,
    s.view.promptId && 'Prompt ' + s.view.promptId, s.view.jobId && 'Take ' + s.view.jobId,
    s.view.board?.take && 'Leaderboard take ' + s.view.board.take,
    s.image && 'Screenshot — ' + s.id + '.jpg'
  ].filter(Boolean).join('\n\n'))].join('\n\n');
}

function node(parent, tag, value) {
  const el = document.createElement(tag);
  el.textContent = value;
  parent.append(el);
  return el;
}

async function capture() {
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: { displaySurface:'browser' }, audio:false, preferCurrentTab:true, monitorTypeSurfaces:'exclude'
  });
  try {
    if (stream.getVideoTracks()[0].getSettings().displaySurface !== 'browser') throw Error('Select the DAMAGE browser tab.');
    const player = document.createElement('video');
    player.muted = true;
    player.srcObject = stream;
    await player.play();
    return await createImageBitmap(player);
  } finally { stream.getTracks().forEach(t => t.stop()); }
}

export function setupStops({api, getProject, snapshot, restore, toast}) {
  const dialog = $('stops'), list = $('stops-list'), form = $('stops-edit'), error = $('stops-error');
  let owner, stops = [], editing, view, photo, previewUrl;
  const url = id => '/api/projects/' + id + '/recording-stops';
  const guard = fn => async event => {
    error.textContent = '';
    try { await fn(event); }
    catch (e) {
      if (dialog.open) error.textContent = e.message;
      else toast(e.message, true);
    }
  };
  function badge(id, data) {
    if (getProject()?.id !== id) return;
    const button = $('recording-log');
    button.disabled = false;
    button.classList.toggle('paused', data.some(held));
    button.textContent = (data.some(held) ? 'Paused · ' : '') + 'Recording stops' + (data.length ? ' · ' + data.length : '');
  }
  async function update(body, id) {
    if (getProject()?.id !== owner) throw Error('Project changed. Reopen the log.');
    stops = await api(url(owner) + (id ? '/' + id : ''), id ? 'PATCH' : 'POST', body);
    badge(owner, stops);
    $('stops-search').value = '';
    render();
  }
  function action(parent, title, fn) {
    const b = node(parent,'button',title);
    b.className = 'quiet';
    b.onclick = guard(fn);
    return b;
  }
  function render() {
    form.hidden = true;
    list.hidden = $('stops-add').hidden = $('stops-export').hidden = false;
    $('stops-export').disabled = !stops.length;
    const items = $('stops-items');
    items.replaceChildren();
    const query = $('stops-search').value.toLowerCase().trim();
    stops.forEach((s,i) => {
      const v = s.view;
      if (![s.title,s.tags,s.finding,s.narration,label(v),v.jobId,v.board?.take].join(' ').toLowerCase().includes(query)) return;
      const card = node(items,'article','');
      card.dataset.stopId = s.id;
      node(card,'small', [new Date(s.createdAt).toLocaleString(),held(s) ? 'ON HOLD' : s.resolvedAt ? 'Released' : '',s.recorded ? 'Recorded' : '',s.tags].filter(Boolean).join(' · '));
      node(card,'h3',String(i+1).padStart(2,'0') + '  ' + s.title);
      node(card,'small',label(v));
      if (s.finding) node(card,'p',s.finding);
      if (s.narration) node(card,'blockquote',s.narration);
      const detail = node(card,'details','');
      node(detail,'summary','Saved evidence');
      node(detail,'p',[v.jobId,v.board?.take,v.evidence,v.board?.results].filter(Boolean).join('\n'));
      if (s.image) {
        const a = node(detail,'a','');
        a.href = url(owner) + '/' + s.id;
        a.target = '_blank'; a.rel = 'noopener';
        const img = node(a,'img','');
        img.alt = 'Open screenshot'; img.loading = 'lazy'; img.src = a.href;
      }
      const buttons = node(card,'div','');
      action(buttons,'Return to view',async () => {
        if (owner !== getProject()?.id) throw Error('Reopen this project first.');
        if ($('review-checklist-dialog').open) throw Error('Close the checklist editor first to preserve your edits.');
        dialog.close();
        await restore(v);
      }).className = '';
      action(buttons,'Edit',() => edit(s));
      action(buttons,s.recorded ? 'Mark unrecorded' : 'Mark recorded',() => update({revision:s.revision, recorded:!s.recorded},s.id));
      if (held(s)) action(buttons,'Resolve decision',() => {
        if (confirm('Release this hold? Scheduled retries may resume once all holds are resolved.')) return update({revision:s.revision,resolve:true},s.id);
      });
    });
    if (!items.children.length) node(items,'p',stops.length ? 'No matching stops.' : 'Save this moment with a note, a screenshot and a talking point. Return here when you’re ready to record.');
  }
  function preview(bitmap) {
    URL.revokeObjectURL(previewUrl);
    photo = null;
    $('stops-preview').hidden = $('stops-remove').hidden = true;
    if (!bitmap) return;
    const canvas = document.createElement('canvas');
    const scale = Math.min(1,1920/bitmap.width,1440/bitmap.height);
    canvas.width = bitmap.width*scale; canvas.height = bitmap.height*scale;
    canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height);
    bitmap.close();
    photo = canvas.toDataURL('image/jpeg',.86).split(',')[1];
    if (photo.length > 1500000) photo = canvas.toDataURL('image/jpeg',.56).split(',')[1];
    previewUrl = URL.createObjectURL(new Blob([Uint8Array.from(atob(photo),c=>c.charCodeAt(0))],{type:'image/jpeg'}));
    $('stops-preview').src = previewUrl;
    $('stops-preview').hidden = $('stops-remove').hidden = false;
  }
  function edit(s) {
    editing = s;
    view = s?.view || snapshot();
    form.hidden = false;
    list.hidden = $('stops-add').hidden = $('stops-export').hidden = true;
    $('stops-context').textContent = label(view);
    for (const field of fields) $('stops-'+field).value = s?.[field] || '';
    $('stops-kind').value = s?.kind || 'recording';
    $('stops-kind').disabled = $('stops-capture').hidden = !!s;
    $('stops-kind').onchange();
    preview(null);
    $('stops-title').focus();
  }
  async function open(add) {
    owner = getProject().id;
    stops = await api(url(owner));
    if (getProject()?.id !== owner) return;
    badge(owner, stops);
    $('stops-project').textContent = getProject().name;
    $('stops-search').value = '';
    dialog.showModal();
    if (add) edit(); else render();
    dialog.querySelector('.dialog-panel-body').scrollTop = 0;
  }
  $('recording-log').onclick = guard(() => open(false));
  document.querySelectorAll('[data-record-stop]').forEach(b => b.onclick = guard(() => open(true)));
  $('stops-search').oninput = render;
  $('stops-close').onclick = () => dialog.close();
  $('stops-back').onclick = () => { error.textContent = ''; render(); };
  $('stops-add').onclick = guard(() => edit());
  $('stops-kind').onchange = () => $('stops-warning').hidden = $('stops-kind').value !== 'decision' || !!editing;
  $('stops-remove').onclick = () => preview(null);
  $('stops-shot').disabled = !navigator.mediaDevices?.getDisplayMedia;
  $('stops-shot').onclick = guard(async () => {
    dialog.close();
    try { preview(await capture()); }
    finally { dialog.showModal(); }
  });
  form.onpaste = guard(async event => {
    const file = event.clipboardData.files[0];
    if (!editing && file?.type.startsWith('image/')) {
      event.preventDefault();
      preview(await createImageBitmap(file));
    }
  });
  form.onsubmit = guard(async event => {
    event.preventDefault();
    const input = Object.fromEntries(fields.map(f => [f,$('stops-'+f).value]));
    $('stops-save').disabled = true;
    try {
      await update({...input, ...(editing ? {revision:editing.revision} : {view,kind:$('stops-kind').value,image:photo})},editing?.id);
      const target = editing ? [...$('stops-items').children].find(el => el.dataset.stopId === editing.id) : $('stops-items').lastElementChild;
      target?.scrollIntoView({block:'nearest'});
    } finally { $('stops-save').disabled = false; }
  });
  $('stops-export').onclick = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([stopLog(getProject().name,stops)],{type:'text/markdown'}));
    a.download = 'recording-stops.md'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href),1000);
  };
  return id => {
    $('recording-log').disabled = true;
    api(url(id)).then(data => badge(id,data)).catch(e => toast(e.message,true));
  };
}
