import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { atomicWrite, digest, optional, safeKey } from './storage.mjs';
import { assert, folders } from './domain.mjs';
import { readStops } from './recording-stops.mjs';
import { allAttempts } from '../public/costs.mjs';

const uuid = /^[a-f0-9-]{36}$/;
const checksum = /^[a-f0-9]{64}$/;
const maxFile = 100*1024*1024;
const media = /^[a-f0-9-]{36}\.(png|jpg|webp|mp4|webm|mp3|wav)$/;
const assetFolders = [...folders,'generations'];
const encode = data=>Buffer.from(JSON.stringify(data));
const blobKey = hash=>'objects/'+hash;
const snapshotKey = hash=>'snapshots/'+hash+'.json';
const fileName = a=>{
  assert(uuid.test(a.id) && media.test(a.file) && a.file.startsWith(a.id+'.'),'Invalid media file.');
  return a.file;
};
const assetKey = a=>{
  assert(assetFolders.includes(a.folder),'Invalid asset folder.');
  return a.folder+'/'+fileName(a);
};
async function readLocal(file) {
  const info = await lstat(file);
  assert(info.isFile() && info.size<=maxFile,'Missing or oversized backup input.');
  return readFile(file);
}
async function verified(provider,key,hash) {
  assert(checksum.test(hash),'Invalid backup checksum.');
  const response=await provider.get(safeKey(key));
  const chunks=[];
  let size=0;
  for await(const chunk of response.body){
    size+=chunk.length;
    assert(size<=maxFile,'Oversized backup object.');
    chunks.push(chunk);
  }
  const bytes=Buffer.concat(chunks);
  assert(digest(bytes)===hash,'Backup verification failed. No project was restored.',409);
  return bytes;
}
function inspect(value,fn) {
  if (!value || typeof value!=='object') return;
  if (!Array.isArray(value)) fn(value);
  for (const child of Object.values(value)) inspect(child,fn);
}
function checkBooks(books) {
  assert(Array.isArray(books) && books.every(b=>Array.isArray(b.records) &&
    b.records.every(r=>typeof r.id==='string' && r.draft && typeof r.draft==='object')),'Invalid browser drafts.');
}
function disableAutomation(project) {
  delete project.pitchAutomaticSince;
  for (const j of [...project.jobs,...(project.jobArchives||[]).flatMap(a=>a.jobs)]) {
    if (j.retryPolicy) j.retryPolicy.maxRetries=0;
    delete j.nextRetryAt;
    if (['submitting','running','queued'].includes(j.status)) {
      j.originalStatus=j.status;
      j.status='submission_unknown';
      j.error='Restored snapshot. Check the original provider task before rerunning.';
    }
    for (const run of j.pitchAnalyses||[]) if (['queued','running'].includes(run.status)) {
      run.status='error'; run.error='Paused on restore.';
    }
  }
}

// A snapshot is a manifest committed last, plus immutable SHA-256 media objects.
// Only receipts and transfer counts live in the index. Losing it does not lose a backup.
export class ProjectBackups {
  constructor(store,library,storage) {
    this.store=store;
    this.library=library;
    this.storage=storage;
    this.dir=path.join(store.root,'.storage');
  }
  async receipts(){ return JSON.parse(await optional(path.join(this.dir,'snapshots.json'),'[]')); }
  async save(project,books,expected,report=()=>{}) {
    checkBooks(books);
    const provider=await this.storage.forRole('projects');
    assert(provider && provider.id===expected,'Project destination changed. Review storage settings.',409);
    const p=structuredClone(project), stops=await readStops(this.store.dir(p.id));
    const refs=new Set(), external=[], entityIds=new Set();
    inspect([p,books],v=>{
      if (v.elementId) refs.add(v.elementId);
      if (v.entityId) entityIds.add(v.entityId);
      if (Array.isArray(v.entityRefs)) for (const e of v.entityRefs) entityIds.add(e.id);
      if (v.sourceProjectId && v.sourceProjectId!==p.id && v.assetId && (!v.source || v.source==='local')) external.push(v);
    });
    const elements=[];
    for (const e of await this.library.list()) {
      if (e.projectId!==p.id && e.asset?.source?.projectId!==p.id && !refs.has(e.id)) continue;
      elements.push(await this.library.versions(e.id));
    }
    const available=new Set(elements.map(versions=>versions[0].id));
    assert([...refs].every(id=>available.has(id)),'An element referenced by this project is missing. Check its library before backup.',409);
    const readList=async name=>JSON.parse(await optional(path.join(this.store.root,name+'.json'),'[]'));
    const entities=(await readList('entities')).filter(e=>e.projectId===p.id || entityIds.has(e.id));
    const legacy=(await readList('elements')).filter(e=>e.projectId===p.id);
    const manifest={format:'damage/1',createdAt:new Date().toISOString(),project:p,books,elements,entities,legacy,stops,files:{}};
    const seen=new Set();
    let uploaded=0, reused=0, bytes=0;
    const add=async(key,file)=>{
      const data=await readLocal(file), hash=digest(data);
      manifest.files[safeKey(key)]=hash;
      bytes+=data.length;
      if (seen.has(hash) || await provider.exists(blobKey(hash))) reused++;
      else {
        await provider.put(blobKey(hash),data);
        uploaded+=data.length;
      }
      seen.add(hash);
      report(data.length);
    };
    const dir=this.store.dir(p.id);
    for (const asset of p.assets) await add(assetKey(asset),this.store.assetPath(p,asset));
    for (const alias of external) {
      if (!p.assets.some(a=>a.id===alias.assetId)) {
        const owner=await this.store.get(alias.sourceProjectId), a=owner.assets.find(a=>a.id===alias.assetId);
        assert(a,'Shared reference missing. Link it again before backup.');
        await add(assetKey(a),this.store.assetPath(owner,a));
        p.assets.push(structuredClone(a));
      }
      alias.sourceProjectId=p.id;
    }
    for (const versions of elements) for (const v of versions) {
      if (v.asset) await add('elements/'+v.id+'/'+v.versionId+'/'+fileName(v.asset),(await this.library.assetPath(v.id,v.versionId)).file);
    }
    for (const stop of stops) if (stop.image) {
      assert(uuid.test(stop.id),'Invalid recording stop.');
      await add(stop.id+'.jpg',path.join(dir,stop.id+'.jpg'));
    }
    let reports=[];
    try { reports=await readdir(path.join(dir,'analysis-reports')); } catch(e){ if (e.code!=='ENOENT') throw e; }
    for (const file of reports.filter(f=>/^[a-f0-9-]{36}\.json$/.test(f))) {
      await add('analysis-reports/'+file,path.join(dir,'analysis-reports',file));
    }
    const data=encode(manifest), hash=digest(data);
    assert(data.length<=maxFile,'Project metadata exceeds 100 MB.');
    await provider.put(snapshotKey(hash),data,'application/json');
    const receipt={id:hash,projectId:p.id,name:p.name,provider:provider.id,createdAt:manifest.createdAt,
      bytes:bytes+data.length,uploaded:uploaded+data.length,reused,files:Object.keys(manifest.files).length,
      drafts:books.reduce((n,b)=>n+b.records.length,0)};
    await atomicWrite(path.join(this.dir,'snapshots.json'),JSON.stringify([receipt,...await this.receipts()]));
    return receipt;
  }
  async restore({id,provider:destination},report=()=>{}) {
    assert(typeof id==='string' && checksum.test(id),'Enter the 64-character recovery ID.');
    const provider=this.storage.open(destination,await this.storage.settings());
    const data=await verified(provider,snapshotKey(id),id);
    const m=JSON.parse(data);
    assert(m.format==='damage/1' && uuid.test(m.project?.id) && Array.isArray(m.project.assets)
      && Array.isArray(m.project.jobs) && Array.isArray(m.elements),'Unsupported snapshot.');
    checkBooks(m.books);
    const old=m.project.id, fresh=randomUUID(), ids=new Map([[old,fresh]]);
    const mapId=id=>{assert(uuid.test(id) && !ids.has(id),'Invalid or duplicate snapshot ID.');ids.set(id,randomUUID());};
    for (const prompt of m.project.prompts||[]) mapId(prompt.id);
    for (const versions of m.elements) mapId(versions[0].id);
    for (const item of [...m.entities,...m.legacy]) mapId(item.id);
    // Remap structured IDs only. Preserve original compiled text, tags, provider IDs and evidence.
    const rewrite=(v,key='')=>{
      if (Array.isArray(v)) return v.map(x=>rewrite(x,key));
      if (v && typeof v==='object') return Object.fromEntries(Object.entries(v).map(([k,x])=>[ids.get(k)||k,rewrite(x,k)]));
      if (typeof v!=='string' || key==='tagProject') return v;
      if (key==='baseline' && v.startsWith('{')) {
        try { return JSON.stringify(rewrite(JSON.parse(v))); } catch { return v; }
      }
      if (ids.has(v) && /^(id|.*Id|.*Ids|prompt|selected|active)$/i.test(key)) return ids.get(v);
      if (v.startsWith('/api/projects/'+old+'/')) return v.replace(old,fresh);
      return v;
    };
    const {project,books,elements,entities,legacy,stops}=rewrite(m);
    project.name=(project.name.slice(0,86)+' (restored)').trim();
    project.hidden=false;
    project.restoredFrom={projectId:old,snapshot:id};
    project.updatedAt=new Date().toISOString();
    disableAutomation(project);
    const staging=path.join(this.store.root,'.restore-'+fresh), published=[];
    const write=async(key,bytes)=>{
      const file=path.join(staging,safeKey(key));
      await mkdir(path.dirname(file),{recursive:true});
      await writeFile(file,bytes,{mode:0o600});
    };
    const copy=async(source,target)=>{
      const hash=m.files[safeKey(source)];
      const bytes=await verified(provider,blobKey(hash),hash);
      await write(target,bytes);
      report(bytes.length);
    };
    const rollback=[];
    try {
      for (const folder of assetFolders) await mkdir(path.join(staging,'project',folder),{recursive:true});
      for (const a of project.assets) await copy(assetKey(a),'project/'+assetKey(a));
      for (const stop of stops) if (stop.image) {
        assert(uuid.test(stop.id),'Invalid stop.');
        await copy(stop.id+'.jpg','project/'+stop.id+'.jpg');
      }
      await write('project/recording-stops.json',encode(stops));
      for (const f of Object.keys(m.files).filter(f=>/^analysis-reports\/[a-f0-9-]{36}\.json$/.test(f))) await copy(f,'project/'+f);
      for (const [index,versions] of elements.entries()) {
        for (const [i,v] of versions.entries()) {
          assert(uuid.test(v.versionId) && v.id===versions[0].id,'Invalid element history.');
          v.projectId=fresh;
          const prefix='library/'+v.id+'/'+(i ? 'archive/'+v.versionId+'/' : '');
          if (v.asset) await copy('elements/'+m.elements[index][0].id+'/'+v.versionId+'/'+fileName(v.asset),prefix+v.asset.file);
          await write(prefix+'config.json',encode(v));
        }
      }
      await write('project/project.json',encode(project));
      // A durable recovery copy also survives a failed browser IndexedDB write.
      await write('project/restored-drafts.json',encode(books));
      await mkdir(this.library.root,{recursive:true});
      for (const [file,items] of [['entities.json',entities],['elements.json',legacy]]) {
        if (!items.length) continue;
        const dest=path.join(this.store.root,file), prior=await optional(dest,'[]');
        for (const item of items) for (const version of [item,...(item.versions||[])]) {
          version.scope='project';version.projectId=fresh;
        }
        await atomicWrite(dest,encode([...JSON.parse(prior),...items]));
        rollback.push(()=>atomicWrite(dest,prior));
      }
      for (const [v] of elements) {
        const dest=this.library.dir(v.id);
        await rename(path.join(staging,'library',v.id),dest);
        published.push(dest);
      }
      await rename(path.join(staging,'project'),this.store.dir(fresh));
      return {id:fresh,books};
    } catch(e) {
      for (const undo of rollback.reverse()) await undo();
      for (const dir of published) await rm(dir,{recursive:true,force:true});
      throw e;
    } finally { await rm(staging,{recursive:true,force:true}); }
  }
  async video(project,asset) {
    // Local import has already succeeded. A backup failure must never retry a paid task.
    const file=path.join(this.dir,'videos',project.id+'.json');
    const records=JSON.parse(await optional(file,'{}'));
    try {
      const provider=await this.storage.forRole('videos');
      if (!provider) return;
      const bytes=await readLocal(this.store.assetPath(project,asset));
      await provider.put(project.id+'/generations/'+fileName(asset),bytes,asset.mime);
      records[asset.id]={provider:provider.id,bytes:bytes.length};
    } catch { records[asset.id]={failed:true}; }
    await atomicWrite(file,JSON.stringify(records));
  }
  async retryVideos(project,expected) {
    const dest=await this.storage.forRole('videos');
    assert(dest && dest.id===expected,'Check the saved video backup destination.',409);
    const records=JSON.parse(await optional(path.join(this.dir,'videos',project.id+'.json'),'{}'));
    for (const a of project.assets) if (a.generation && records[a.id]?.failed) await this.video(project,a);
    return this.usage(project);
  }
  async usage(project) {
    const receipts=(await this.receipts()).filter(r=>r.projectId===project.id);
    const videos=Object.values(JSON.parse(await optional(path.join(this.dir,'videos',project.id+'.json'),'{}')));
    const rejected=new Set(allAttempts(project).filter(j=>j.overallReview==='fail').map(j=>j.assetId));
    const sum=items=>items.reduce((n,a)=>n+(a.size||0),0);
    const generated=project.assets.filter(a=>a.generation);
    return {media:sum(project.assets),generated:sum(generated),rejected:sum(generated.filter(a=>rejected.has(a.id))),
      snapshots:receipts.length,latest:receipts[0] || null,
      reused:receipts.reduce((n,r)=>n+r.reused,0),uploaded:receipts.filter(r=>r.provider!=='local').reduce((n,r)=>n+r.uploaded,0)
        +videos.filter(v=>v.provider!=='local').reduce((n,v)=>n+(v.bytes||0),0),
      videoFailures:videos.filter(v=>v.failed).length,videoCopies:videos.filter(v=>v.bytes).length};
  }
}
