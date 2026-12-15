const $=id=>document.getElementById(id);
const roles=['references','elements','projects','videos'];
const count=(n,label)=>n+' '+label+(n===1?'':'s');
const size=n=>{
  const unit=Math.min(4,Math.floor(Math.log10(Math.max(1,n))/3));
  return Number((n/1000**unit).toFixed(2))+' '+['B','KB','MB','GB','TB'][unit];
};

export function setupStorage({api,getProject,collectBooks,importBooks}) {
  const dialog=$('storage-dialog'), status=$('storage-status');
  let state,receipts=[],busy=false;
  const provider=id=>state.providers.find(p=>p.id===id);
  const selected=()=>provider($('storage-provider').value);
  const message=(text,error=false)=>{status.textContent=text;status.classList.toggle('error',error);};
  function run(text,fn) {
    return async e=>{
      e?.preventDefault();
      if (busy) return;
      busy=true;
      message(text);
      const panel=dialog.querySelector('.dialog-panel-body');
      panel.inert=true;
      try { await fn(); }
      catch(error){message(error.message,true);}
      finally {panel.inert=false;busy=false;}
    };
  }
  dialog.querySelector('[data-close]').addEventListener('click',e=>{if (busy) e.stopImmediatePropagation();},true);
  dialog.oncancel=e=>{if (busy) e.preventDefault();};
  function fields(){
    const p=selected(), dropbox=p.id==='dropbox';
    $('storage-fields').hidden=dropbox;
    $('storage-fields').replaceChildren(...[...p.fields,...p.secrets].map(name=>{
      const label=document.createElement('label'),input=document.createElement('input');
      const credential=p.secrets.includes(name);
      label.textContent=p.labels[name] || name;
      input.id='storage-'+name;
      input.type=credential?'password':'text';
      input.autocomplete=credential?'new-password':'off';
      input.required=!credential || !p.configured;
      input.value=p.config[name] || '';
      if (credential) input.placeholder=p.configured?'Saved · leave blank to keep':'Required';
      label.append(input);
      return label;
    }));
    $('storage-dropbox').hidden=!dropbox;
    $('storage-remove').hidden=dropbox || !p.configured;
    $('storage-check').disabled=!p.configured;
    $('storage-save').hidden=dropbox;
    $('storage-guidance').textContent=p.guidance || 'Use the existing Dropbox authorization and folder.';
  }
  function receipt(r){
    $('storage-source').value=r?.provider || state.routes.projects;
    $('storage-code').value=r?.id || '';
  }
  function render(){
    for (const role of roles) {
      const select=$('route-'+role);
      const items=state.providers.filter(p=>role!=='references'||p.links);
      select.replaceChildren(...items.map(p=>{
        const option=new Option(p.name+(p.configured?'':' · setup required'),p.id);
        option.disabled=!p.configured;
        return option;
      }));
      if(role!=='projects') select.prepend(new Option('Off','off'));
      select.value=state.routes[role];
    }
    const current=$('storage-provider').value;
    $('storage-provider').replaceChildren(...state.providers.filter(p=>p.id!=='local').map(p=>new Option(p.name+(p.configured?' · configured':''),p.id)));
    $('storage-provider').value=current || 'r2';
    fields();
    $('storage-source').replaceChildren(...state.providers.map(p=>new Option(p.name,p.id)));
    $('storage-history').replaceChildren(new Option('Enter a recovery ID…',''),...receipts.map(r=>
      new Option(r.name+' · '+new Date(r.createdAt).toLocaleString()+' · '+provider(r.provider).name+' · '+size(r.bytes),r.id)));
    const project=getProject(), last=receipts.find(r=>r.projectId===project?.id) || receipts[0];
    $('storage-history').value=last?.id || '';
    receipt(last);
    $('storage-snapshot').hidden=!project;
    $('storage-project-name').textContent=project?.name || '';
    $('storage-backup').textContent='Back up to '+provider(state.routes.projects).name;
  }
  async function reload(){
    [state,receipts]=await Promise.all([api('/api/storage'),api('/api/storage/backups')]);
    render();
    const project=getProject();
    if (project) {
      const u=await api('/api/projects/'+project.id+'/storage');
      $('storage-summary').textContent=size(u.media)+' of project media · '+count(u.snapshots,'snapshot')+' · '+u.videoCopies+' videos backed up separately'+
        (u.videoFailures?' · '+u.videoFailures+' video copies failed':'');
      $('storage-retry').hidden=!u.videoFailures || state.routes.videos==='off';
    }
  }
  async function transfer(kind,work) {
    let done=false, pending=false;
    const timer=setInterval(async()=>{
      if (pending) return;
      pending=true;
      try {
        const {transfer:t}=await api('/api/storage/progress');
        if (!done && t?.kind===kind) message((kind==='restore'?'Restoring':'Backing up')+' · '+count(t.files,'file')+' processed · '+size(t.bytes)+'. Other saves wait until this finishes.');
      } catch { /* The transfer request reports its own errors. */ }
      finally {pending=false;}
    },1500);
    try {return await work();}
    finally {done=true;clearInterval(timer);}
  }
  const open=restore=>run('Loading storage…',async()=>{
    dialog.showModal();
    $('storage-services').open=false;
    $('storage-recovery').open=restore;
    await reload();
    if (restore) $('storage-recovery').scrollIntoView({block:'end'});
    else dialog.querySelector('.dialog-panel-body').scrollTop=0;
    message('Local snapshots share this disk. Use a separate destination for device failure protection.');
  });
  $('open-storage').onclick=open(false);
  $('restore-project').onclick=open(true);
  $('cost-storage-open').onclick=open(false);
  $('storage-provider').onchange=fields;
  $('storage-dropbox').onclick=()=>$('configure-dropbox').click();
  $('dropbox-dialog').addEventListener('close',()=>{
    if(dialog.open) void run('Refreshing storage…',reload)();
  });
  dialog.addEventListener('close',()=>{
    $('storage-fields').replaceChildren();
    if ($('cost-dialog').open) void usage();
  });
  $('storage-routes').onsubmit=run('Saving destinations…',async()=>{
    const routes=Object.fromEntries(roles.map(role=>[role,$('route-'+role).value]));
    await api('/api/storage','PATCH',{routes});
    await reload();
    message('Destinations saved. Existing files have not moved.');
  });
  $('storage-config').onsubmit=run('Saving connection…',async()=>{
    const {id,fields,secrets}=selected();
    const config=Object.fromEntries([...fields,...secrets].map(f=>[f,$('storage-'+f).value.trim()]));
    await api('/api/storage','PATCH',{id,config});
    await reload();
    message('Connection saved. Choose its destinations above.');
  });
  $('storage-remove').onclick=run('Removing credentials…',async()=>{
    await api('/api/storage','PATCH',{id:selected().id,config:{},disconnect:true});
    await reload();
    message('Local credentials removed. Remote files retained.');
  });
  $('storage-check').onclick=run('Checking saved connection…',async()=>{
    const result=await api('/api/storage/check','POST',{id:selected().id});
    message('Read access verified for '+result.name+'. Upload permissions are checked when writing.');
  });
  $('storage-history').onchange=()=>receipt(receipts.find(r=>r.id===$('storage-history').value));
  $('storage-copy').onclick=run('Copying…',async()=>{
    const id=$('storage-code').value.trim();
    if(!id) throw Error('Select a snapshot first.');
    await navigator.clipboard.writeText(id);
    message('Recovery ID copied.');
  });
  $('storage-backup').onclick=run('Saving drafts and copying files. Keep DAMAGE open…',async()=>{
    const id=getProject().id, destination=state.routes.projects;
    if (destination!==$('route-projects').value) throw Error('Save the new destinations before backing up.');
    const books=await collectBooks(id);
    const saved=await transfer('backup',()=>api('/api/projects/'+id+'/backups','POST',{books,provider:destination}));
    await reload();
    $('storage-recovery').open=true;
    $('storage-recovery').scrollIntoView({block:'nearest'});
    message('Snapshot saved · '+count(saved.files,'file')+' · '+count(saved.drafts,'draft')+' · '+count(saved.reused,'upload')+' avoided. Keep your recovery ID.');
  });
  $('storage-retry').onclick=run('Retrying video copies…',async()=>{
    await api('/api/projects/'+getProject().id+'/retry-video-backups','POST',{provider:state.routes.videos});
    await reload();
    message('Retry finished. Check the project summary for remaining failures.');
  });
  $('storage-restore').onclick=run('Verifying files and restoring a new copy…',async()=>{
    const input={id:$('storage-code').value.trim(),provider:$('storage-source').value};
    if(!/^[a-f0-9]{64}$/.test(input.id)) throw Error('Select a snapshot or enter its recovery ID.');
    const restored=await transfer('restore',()=>api('/api/storage/restore','POST',input));
    await importBooks(restored);
    for (const modal of [dialog,$('app-settings-dialog'),$('project-dialog'),$('cost-dialog')]) if (modal.open) modal.close();
  });

  let revision=0;
  async function usage(){
    const project=getProject(), request=++revision;
    if (!project) return;
    const stats=$('storage-stats');
    $('storage-total').textContent='Checking…';
    stats.replaceChildren();
    $('storage-rate-results').textContent='';
    try {
      const u=await api('/api/projects/'+project.id+'/storage');
      if (request!==revision || project.id!==getProject()?.id) return;
      $('storage-total').textContent=size(u.media)+' · '+count(u.snapshots,'snapshot');
      for(const [label,value] of [['Project media',size(u.media)],['Generated',size(u.generated)],['Rejected takes',size(u.rejected)],
        ['Latest snapshot',u.latest?size(u.latest.bytes):'—'],['Cloud uploads',size(u.uploaded)],['Duplicate uploads avoided',u.reused]]) {
        const box=document.createElement('div'), number=document.createElement('strong');
        number.textContent=value;
        box.append(label,number);stats.append(box);
      }
      const gb=$('storage-gb'), transfer=$('storage-transfer');
      const estimate=()=>{
        const charge=(n,input)=>input.value && input.validity.valid ? '$'+(n/1e9*Number(input.value)).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:6}) : '—';
        $('storage-rate-results').textContent='Estimated monthly storage '+charge(u.media,gb)+' · Rejected takes '+charge(u.rejected,gb)+' · Transfer '+charge(u.uploaded,transfer);
      };
      gb.oninput=transfer.oninput=estimate;
      estimate();
    } catch { $('storage-total').textContent='Storage usage unavailable'; }
  }
  $('cost-dialog').addEventListener('storage-usage',usage);
}
